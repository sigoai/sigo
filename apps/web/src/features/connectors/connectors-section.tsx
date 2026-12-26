import { connectorsProblem, projectBotConnectors } from "@sigo/connectors/headless";

import { BotSettingsNote, BotSettingsSection } from "../bots/bot-settings-section.tsx";
import { ConnectorServiceRows } from "./connector-service-rows.tsx";
import { useBotConnectors } from "./connectors-api.ts";
import { OwnerAddedServers } from "./owner-added-servers.tsx";

/**
 * `Connectors` in Bot settings (DeskBotMaterials `view=settings`): the services of the catalog, the
 * owner's sign-ins to them, and what this Bot may do with each.
 */
export function ConnectorsSection({
  environmentId,
  botId,
}: {
  readonly environmentId: string;
  readonly botId: string;
}) {
  const api = useBotConnectors(environmentId, botId);

  if (!api.data) {
    return (
      <BotSettingsSection label="Connectors" data-slot="bot-connectors">
        <BotSettingsNote>{api.error ? connectorsProblem(api.error) : "Loading…"}</BotSettingsNote>
      </BotSettingsSection>
    );
  }

  return (
    <BotSettingsSection label="Connectors" data-slot="bot-connectors">
      <ConnectorServiceRows
        api={api}
        rows={projectBotConnectors(api.data, botId).services}
        environmentId={environmentId}
        botId={botId}
      />
    </BotSettingsSection>
  );
}

/**
 * Remote MCP servers of Bot settings: owner-added servers with `McpFrozenManifest` review, drift
 * approval, and per-Bot grants.
 */
export function RemoteMcpServersSection({
  environmentId,
  botId,
}: {
  readonly environmentId: string;
  readonly botId: string;
}) {
  const api = useBotConnectors(environmentId, botId);

  if (!api.data) {
    // `ConnectorsSection` above says why the same read failed.
    if (api.error) return null;
    return (
      <BotSettingsSection label="Remote MCP servers">
        <BotSettingsNote>Loading…</BotSettingsNote>
      </BotSettingsSection>
    );
  }

  const { ownerAdded } = projectBotConnectors(api.data, botId);
  return <OwnerAddedServers api={api} rows={ownerAdded} botId={botId} />;
}
