import type { BotSummary } from "@sigo/bots/contract";

import type { BotHomeRequest } from "../bots/bot-home-view.ts";
import { BotPage } from "../bots/bot-page.tsx";
import type { BotPanelHost } from "../bots/bot-panel-host.ts";
import { FirstBotPage } from "../bots/first-bot-page.tsx";
import { LocalTaskDialog } from "../bots/local-task-dialog.tsx";
import { NewBotDialog } from "../bots/new-bot-dialog.tsx";
import { ConnectionFixDialog } from "../connectors/settings/connection-fix-dialog.tsx";
import { environmentClient } from "../environment/environment-api.ts";
import { EnvironmentContext, type EnvironmentSession } from "../environment/environment-context.ts";

function buildDesktopEnvironmentSession(service: URL, environmentId: string): EnvironmentSession {
  const client = environmentClient({ via: "local", environmentId });
  return {
    host: true,
    environmentId,
    local: true,
    localEnvironmentId: environmentId,
    service,
    relayAccount: undefined,
    client,
  };
}

/** Embedded `host: "desktop"` Bot conversation & settings surface backed by the Rust carrier. */
export function DesktopBotSurface({
  service,
  botId,
  environmentId = "",
  panelHost,
  request,
  decision,
}: {
  readonly service: URL;
  readonly botId: string;
  readonly environmentId?: string | undefined;
  /** The tab whose View menu shows Bot home; none on the address of a Bot outside the tabs. */
  readonly panelHost?: BotPanelHost | undefined;
  readonly request?: BotHomeRequest | undefined;
  readonly decision?: string | undefined;
}) {
  const session = buildDesktopEnvironmentSession(service, environmentId);
  return (
    <EnvironmentContext value={session}>
      <div
        data-slot="desktop-bot-surface"
        className="absolute inset-0 flex flex-col bg-surface-ground text-fg"
      >
        <BotPage
          environmentId={environmentId}
          botId={botId}
          panelHost={panelHost}
          request={request}
          decision={decision}
        />
      </div>
    </EnvironmentContext>
  );
}

/** Embedded `host: "desktop"` page of the Bot that the first message makes. */
export function DesktopFirstBotSurface({
  service,
  environmentId = "",
  onBot,
}: {
  readonly service: URL;
  readonly environmentId?: string | undefined;
  readonly onBot: (bot: BotSummary) => void;
}) {
  const session = buildDesktopEnvironmentSession(service, environmentId);
  return (
    <EnvironmentContext value={session}>
      <div
        data-slot="desktop-first-bot-surface"
        className="absolute inset-0 flex flex-col bg-surface-ground text-fg"
      >
        <FirstBotPage environmentId={environmentId} onBot={onBot} />
      </div>
    </EnvironmentContext>
  );
}

/** Embedded `host: "desktop"` New Bot tab: the creation dialog over an empty Bot surface. */
export function DesktopNewBotSurface({
  service,
  environmentId = "",
  active,
  onClose,
  onCreated,
}: {
  readonly service: URL;
  readonly environmentId?: string | undefined;
  readonly active: boolean;
  readonly onClose: () => void;
  readonly onCreated: (bot: BotSummary) => void;
}) {
  const session = buildDesktopEnvironmentSession(service, environmentId);
  return (
    <EnvironmentContext value={session}>
      <div data-slot="desktop-new-bot-surface" className="absolute inset-0 bg-surface-ground" />
      <NewBotDialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        environmentId={environmentId}
        computerName="This computer"
        tab={{ active }}
        onCreated={onCreated}
      />
    </EnvironmentContext>
  );
}

/** Embedded `host: "desktop"` dialog that native Settings opens for a connection. */
export function DesktopConnectorSurface({
  service,
  connectionId,
  environmentId = "",
  active,
  onClose,
}: {
  readonly service: URL;
  readonly connectionId: string;
  readonly environmentId?: string | undefined;
  readonly active: boolean;
  readonly onClose: () => void;
}) {
  const session = buildDesktopEnvironmentSession(service, environmentId);
  return (
    <EnvironmentContext value={session}>
      <div data-slot="desktop-connector-surface" className="absolute inset-0 bg-surface-ground" />
      <ConnectionFixDialog
        environmentId={environmentId}
        connectionId={connectionId}
        active={active}
        onClose={onClose}
      />
    </EnvironmentContext>
  );
}

/** The card of a Local Task over the native window, which `Needs you` opens. */
export function DesktopLocalTaskSurface({
  service,
  environmentId = "",
  ...dialog
}: {
  readonly service: URL;
  readonly environmentId?: string | undefined;
  readonly botId: string;
  readonly taskId: string;
  readonly onOpenChat: (outside?: string) => void;
  readonly onClose: () => void;
}) {
  const session = buildDesktopEnvironmentSession(service, environmentId);
  return (
    <EnvironmentContext value={session}>
      <div data-slot="desktop-local-task-surface" className="absolute inset-0 bg-surface-ground" />
      <LocalTaskDialog environmentId={environmentId} closeOnRouteChange={false} {...dialog} />
    </EnvironmentContext>
  );
}
