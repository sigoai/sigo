import {
  disconnectLeftover,
  listConnectionRows,
  listConnectionUses,
  type ConnectionRow,
} from "@sigo/connectors/headless";
import { DOMAIN_CODES, isDaemonRpcError } from "@sigo/daemon-protocol";
import { useRef, useState } from "react";

import { useBotConnectors } from "../connectors-api.ts";
import { ConnectorDialog } from "../dialog/connector-dialog.tsx";
import { useConnectorDialog } from "../dialog/use-connector-dialog.ts";
import { ComputerGroup, type ComputerReading } from "./computer-group.tsx";
import type { ConnectorBot } from "./connectors-page-view.tsx";
import { DisconnectDialog } from "./disconnect-dialog.tsx";

/** A sign-in that the owner still has to end at the service. */
export type Leftover = ReturnType<typeof disconnectLeftover> & { readonly service: string };

const FRESH_MS = 2_000;

/** The connections of one computer with everything that can be done to them. */
export function ComputerConnectors({
  environmentId,
  name,
  reading,
  bots,
  onTryAgain,
  onDisconnected,
  onSaid,
  onFocusLost,
}: {
  readonly environmentId: string;
  readonly name: string;
  readonly reading: ComputerReading;
  readonly bots: ReadonlyMap<string, ConnectorBot>;
  readonly onTryAgain: () => void;
  /** The connection is gone. The group may go with it, so the page keeps what is left to do. */
  readonly onDisconnected: (leftover: Leftover | undefined) => void;
  /** For a screen reader. */
  readonly onSaid: (text: string) => void;
  /** What had the keyboard is gone. */
  readonly onFocusLost: () => void;
}) {
  const api = useBotConnectors(
    environmentId,
    undefined,
    reading !== "offline" && reading !== "closed",
  );
  const [asking, setAsking] = useState<ConnectionRow>();
  const [trouble, setTrouble] = useState<{ connectionId: string; text: string }>();
  const [fresh, setFresh] = useState<string>();
  const group = useRef<HTMLDivElement>(null);
  const { data } = api;
  const dialog = useConnectorDialog({
    api,
    bot: undefined,
    computerName: name,
    onMade: ({ connection }) => {
      setFresh(connection.id);
      setTimeout(() => setFresh((now) => (now === connection.id ? undefined : now)), FRESH_MS);
      const entry = data?.catalog.find(({ id }) => id === connection.connectorId);
      onSaid(`${entry?.name ?? connection.displayName} is connected.`);
    },
  });

  /** By name, as the grants come in an order that says nothing. */
  const usesOf = (connectionId: string) =>
    data
      ? listConnectionUses(data, connectionId).toSorted((a, b) =>
          (bots.get(a.botId)?.name ?? "").localeCompare(bots.get(b.botId)?.name ?? ""),
        )
      : [];

  function ended(row: ConnectionRow, leftover: Leftover | undefined) {
    setAsking(undefined);
    onSaid(leftover ? "" : `${row.name} is disconnected.`);
    onDisconnected(leftover);
  }

  function disconnect(row: ConnectionRow) {
    setTrouble(undefined);
    api.disconnect.mutate(row.connection.id, {
      onSuccess({ manualRevocation }) {
        ended(
          row,
          manualRevocation && {
            ...disconnectLeftover(row.name, name, manualRevocation),
            service: row.name,
          },
        );
      },
      onError(error) {
        if (isDaemonRpcError(error) && error.domainCode === DOMAIN_CODES.CONNECTION_NOT_FOUND) {
          // It was ended from somewhere else, or by a try whose answer got lost.
          ended(row, undefined);
          return;
        }
        setTrouble({
          connectionId: row.connection.id,
          text: `${name} did not answer, so ${row.name} may still be connected. Check that it is on, then try again.`,
        });
      },
    });
  }

  function returnFocus() {
    const id = asking?.connection.id;
    const rows = group.current?.querySelectorAll<HTMLElement>("[data-connection-id]") ?? [];
    const row = [...rows].find((item) => item.dataset.connectionId === id);
    const more = row?.querySelector<HTMLElement>('[data-slot="connection-more"]');
    if (more) more.focus();
    else onFocusLost();
  }

  return (
    <div ref={group}>
      <ComputerGroup
        environmentId={environmentId}
        name={name}
        reading={reading}
        connections={
          data &&
          listConnectionRows(data).map((row) => ({
            row,
            uses: usesOf(row.connection.id),
          }))
        }
        bots={bots}
        fresh={fresh}
        trouble={asking ? undefined : trouble}
        onTryAgain={onTryAgain}
        onReconnect={dialog.reconnect}
        onReview={dialog.review}
        onDisconnect={(row) => {
          setTrouble(undefined);
          setAsking(row);
        }}
      />
      <ConnectorDialog flow={dialog} />
      {asking && data && (
        <DisconnectDialog
          row={asking}
          uses={usesOf(asking.connection.id)}
          computerName={name}
          bots={bots}
          busy={api.disconnect.isPending}
          problem={trouble?.text}
          onConfirm={() => disconnect(asking)}
          onCancel={() => setAsking(undefined)}
          onClosed={returnFocus}
        />
      )}
    </div>
  );
}
