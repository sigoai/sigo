import { projectBotConnectedServices } from "@sigo/connectors/headless";

import { BotSettingsNote, BotSettingsSection } from "../bots/bot-settings-section.tsx";
import { ConnectedFirstParty } from "./connected-first-party.tsx";
import { ConnectedMcpServers } from "./connected-mcp.tsx";
import { useBotConnectors } from "./connectors-api.ts";

/**
 * What the Bot is connected to, in its settings (DeskBotMaterials `view=settings`).
 * Manages environment-level first-party Connections (GitHub, Linear, Sentry, Slack) and independent
 * per-Bot `ConnectionGrant`s (`off`, `read`, `write`, `ownWriteAuto`), which open from a connected row.
 */
export function ConnectedServicesSection({
  environmentId,
  botId,
}: {
  readonly environmentId: string;
  readonly botId: string;
}) {
  const api = useBotConnectors(environmentId, botId);
  const { data, isLoading } = api;

  if (isLoading || !data) {
    return (
      <BotSettingsSection label="Connected">
        <BotSettingsNote>Loading…</BotSettingsNote>
      </BotSettingsSection>
    );
  }

  const { firstParty } = projectBotConnectedServices(data, botId);

  return (
    <BotSettingsSection label="Connected" data-slot="bot-connected-services">
      <ConnectedFirstParty
        api={api}
        rows={firstParty}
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
    return (
      <BotSettingsSection label="Remote MCP servers">
        <BotSettingsNote>Loading…</BotSettingsNote>
      </BotSettingsSection>
    );
  }

  const { mcp } = projectBotConnectedServices(api.data, botId);
  return <ConnectedMcpServers api={api} rows={mcp} botId={botId} />;
}
