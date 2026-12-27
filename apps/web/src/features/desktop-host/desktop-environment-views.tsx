import type { BotSummary } from "@sigo/bots/contract";

import { BotPage } from "../bots/bot-page.tsx";
import type { BotPanelHost } from "../bots/bot-panel-host.ts";
import { LocalTaskDialog } from "../bots/local-task-dialog.tsx";
import { NewBotDialog } from "../bots/new-bot-dialog.tsx";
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
}: {
  readonly service: URL;
  readonly botId: string;
  readonly environmentId?: string | undefined;
  /** The tab whose View menu shows Bot home; none on the address of a Bot outside the tabs. */
  readonly panelHost?: BotPanelHost | undefined;
}) {
  const session = buildDesktopEnvironmentSession(service, environmentId);
  return (
    <EnvironmentContext value={session}>
      <div
        data-slot="desktop-bot-surface"
        className="absolute inset-0 flex flex-col bg-surface-ground text-fg"
      >
        <BotPage environmentId={environmentId} botId={botId} panelHost={panelHost} />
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
  readonly onOpenChat: () => void;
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
