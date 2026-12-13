import { projectBotConnectedServices } from "@sigo/connectors/headless";

import { ConnectedFirstParty } from "./connected-first-party.tsx";
import { ConnectedMcpServers } from "./connected-mcp.tsx";
import { useBotConnectors } from "./connectors-api.ts";

/**
 * `Connected services` section inside Bot settings (`BotHomePanel`, Decision 0051).
 * Manages environment-level first-party Connections (GitHub, Linear, Sentry, Slack),
 * independent per-Bot `ConnectionGrant`s (`off`, `read`, `write`, `ownWriteAuto`),
 * and owner-added remote MCP servers with `McpFrozenManifest` review & drift approval.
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
      <section aria-label="Connected services" className="flex flex-col gap-1.5">
        <h3 className="m-0 px-1 text-body font-bold text-fg">Connected services</h3>
        <div className="rounded-card bg-fill-regular px-3 py-2.5 text-body-sm text-fg-subtle">
          Loading connected services…
        </div>
      </section>
    );
  }

  const { firstParty, mcp } = projectBotConnectedServices(data, botId);

  return (
    <section
      aria-label="Connected services"
      data-slot="bot-connected-services"
      className="flex flex-col gap-2"
    >
      <div className="flex items-center justify-between px-1">
        <h3 className="m-0 text-body font-bold text-fg">Connected services</h3>
        <span className="text-caption text-fg-subtle">Stored encrypted locally</span>
      </div>

      <ConnectedFirstParty
        api={api}
        rows={firstParty}
        environmentId={environmentId}
        botId={botId}
      />
      <ConnectedMcpServers api={api} rows={mcp} botId={botId} />
    </section>
  );
}
