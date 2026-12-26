// `Connectors` in mobile Bot settings (ADR-0107): the owner's connections, their state, and what this
// Bot may do with each. Signing in happens on the web or desktop.
import {
  CONNECTORS_UNREADABLE,
  formatConnectionStatus,
  grantLevelsOf,
  projectBotConnectors,
  useBotConnectors,
  type ConnectionGrant,
  type ConnectionView,
} from "@sigo/connectors/headless";
import type { ReactNode } from "react";
import { Text, View } from "react-native";

import { relayConnectionFor } from "../environment/relay.ts";
import { Segmented } from "../ui/index.ts";

const LEVELS = [
  { value: "off", label: "Off" },
  { value: "read", label: "Read only" },
  { value: "write", label: "Read and write" },
] as const;

function Note({ children, alert = false }: { readonly children: ReactNode; alert?: boolean }) {
  return (
    <Text
      accessibilityRole={alert ? "alert" : undefined}
      className="px-1 text-label text-fg-subtle"
      testID="bot-connectors-note"
    >
      {children}
    </Text>
  );
}

export function BotConnectorsSection({
  service,
  environmentId,
  botId,
}: {
  readonly service: URL;
  readonly environmentId: string;
  readonly botId: string;
}) {
  const relay = relayConnectionFor(service, environmentId);
  const { data, error, setGrant } = useBotConnectors(relay.id, relay.rpc, botId);
  const rows = data ? projectBotConnectors(data, botId) : undefined;
  const connections = rows && [
    ...rows.services.flatMap((row) =>
      row.connection ? [{ name: row.name, connection: row.connection, grant: row.grant }] : [],
    ),
    ...rows.ownerAdded.map(({ connection, grant }) => ({
      name: connection.displayName,
      connection,
      grant,
    })),
  ];

  return (
    <View className="gap-2" testID="bot-connectors">
      <Text className="px-1 text-label font-semibold text-fg-subtle">Connectors</Text>
      {connections?.map((row) => (
        <ConnectorRow
          key={row.connection.id}
          {...row}
          onChangeLevel={(level) => setGrant.mutate({ connectionId: row.connection.id, level })}
        />
      ))}
      {setGrant.isError && (
        <Note alert>
          Could not change the access. Check the connection to this Bot and try again.
        </Note>
      )}
      <Note alert={!data && error !== null}>
        {data
          ? "To connect a service or sign in again, use Sigo on the web or desktop."
          : error
            ? CONNECTORS_UNREADABLE
            : "Loading Connectors…"}
      </Note>
    </View>
  );
}

function ConnectorRow({
  name,
  connection,
  grant,
  onChangeLevel,
}: {
  readonly name: string;
  readonly connection: ConnectionView;
  readonly grant: ConnectionGrant | undefined;
  readonly onChangeLevel: (level: ConnectionGrant["level"]) => void;
}) {
  const state = [connection.externalAccountLabel, formatConnectionStatus(connection.status)]
    .filter(Boolean)
    .join(" · ");
  return (
    <View
      className="gap-2.5 rounded-card bg-surface-card p-3.5"
      testID={`bot-connector-${connection.id}`}
    >
      <View className="gap-0.5">
        <Text numberOfLines={1} className="text-body text-fg">
          {name}
        </Text>
        <Text numberOfLines={1} className="text-label text-fg-subtle">
          {state}
        </Text>
      </View>
      {(connection.status === "active" || connection.status === "changed") && (
        <Segmented
          small
          options={LEVELS.filter(({ value }) => grantLevelsOf(connection.kind).includes(value))}
          value={grant?.level ?? "off"}
          onChange={onChangeLevel}
          accessibilityLabel={`Access to ${name}`}
          testID={`bot-connector-level-${connection.id}`}
        />
      )}
    </View>
  );
}
