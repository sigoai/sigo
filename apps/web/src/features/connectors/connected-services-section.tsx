import { projectBotConnectedServices } from "@sigo/connectors/headless";

import { cn, INSET_GROUP_CLASS } from "../../ui/index.ts";
import {
  BOT_SETTINGS_ROW_CLASS,
  BotSettingsRowText,
  BotSettingsSection,
} from "../bots/bot-settings-section.tsx";
import { ConnectedFirstParty } from "./connected-first-party.tsx";
import { ConnectedMcpServers } from "./connected-mcp.tsx";
import { useBotConnectors } from "./connectors-api.ts";

/**
 * `Connected services` section inside Bot settings (`BotHomePanel`, DeskBotChat `panel=settings`).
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

  const description = "Stored encrypted locally.";
  if (isLoading || !data) {
    return (
      <BotSettingsSection label="Connected services" description={description}>
        <div className={cn(INSET_GROUP_CLASS, BOT_SETTINGS_ROW_CLASS, "text-fg-subtle")}>
          Loading connected services…
        </div>
      </BotSettingsSection>
    );
  }

  const { firstParty } = projectBotConnectedServices(data, botId);

  return (
    <BotSettingsSection
      label="Connected services"
      data-slot="bot-connected-services"
      description={description}
    >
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
 * `Remote MCP servers` rows for the Advanced group of Bot settings: owner-added servers with
 * `McpFrozenManifest` review, drift approval, and per-Bot grants. Renders rows only; the caller
 * owns the group.
 */
export function RemoteMcpServerRows({
  environmentId,
  botId,
}: {
  readonly environmentId: string;
  readonly botId: string;
}) {
  const api = useBotConnectors(environmentId, botId);

  if (!api.data) {
    return (
      <div className={BOT_SETTINGS_ROW_CLASS}>
        <BotSettingsRowText title="Remote MCP servers" sub="Loading…" />
      </div>
    );
  }

  const { mcp } = projectBotConnectedServices(api.data, botId);
  return <ConnectedMcpServers api={api} rows={mcp} botId={botId} />;
}
