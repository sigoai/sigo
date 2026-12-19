import { Button, SettingsGroup, SettingsRow, SettingsSection } from "../../ui/index.ts";
import { BotChatView } from "../bots/bot-chat-view.tsx";
import { DesktopDevices } from "../devices/desktop-devices.tsx";
import { environmentClient } from "../environment/environment-api.ts";
import { EnvironmentContext, type EnvironmentSession } from "../environment/environment-context.ts";
import { ModelsSettingsPage } from "../settings/models-settings-page.tsx";
import type { DesktopHost } from "./desktop-host.ts";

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

/** Embedded `host: "desktop"` Account & Devices surface backed by native-confirmed OwnerAccess. */
export function DesktopAccountDevicesSurface({
  desktopHost,
  service,
  accountName,
  environmentId = "",
}: {
  readonly desktopHost: DesktopHost;
  readonly service: URL;
  readonly accountName: string;
  readonly environmentId?: string | undefined;
}) {
  const session = buildDesktopEnvironmentSession(service, environmentId);
  return (
    <EnvironmentContext value={session}>
      <main
        data-layout="settings"
        data-slot="desktop-account-devices-surface"
        className="mx-auto flex min-h-dvh max-w-180 flex-col gap-6 bg-surface-ground px-8 pt-6 pb-8 text-fg"
      >
        <h1 className="m-0 text-headline font-semibold text-fg">Account and devices</h1>
        <SettingsSection title="Account">
          <SettingsGroup>
            <SettingsRow
              label={accountName || "Signed in"}
              description="Signed in through Desktop; terminals and conversations end-to-end encrypted."
            >
              <Button
                type="button"
                variant="secondary"
                onClick={() => desktopHost.signOut(service.origin)}
              >
                Sign out
              </Button>
            </SettingsRow>
          </SettingsGroup>
        </SettingsSection>
        <DesktopDevices />
      </main>
    </EnvironmentContext>
  );
}

/** Embedded `host: "desktop"` Settings > Models surface backed by the Rust Environment carrier. */
export function DesktopModelsSurface({
  service,
  environmentId = "",
}: {
  readonly service: URL;
  readonly environmentId?: string | undefined;
}) {
  const session = buildDesktopEnvironmentSession(service, environmentId);
  return (
    <EnvironmentContext value={session}>
      <main
        data-layout="settings"
        className="mx-auto flex min-h-dvh max-w-180 flex-col gap-6 bg-surface-ground px-8 pt-6 pb-8 text-fg"
      >
        <ModelsSettingsPage />
      </main>
    </EnvironmentContext>
  );
}

/** Embedded `host: "desktop"` Bot conversation & settings surface backed by the Rust carrier. */
export function DesktopBotSurface({
  service,
  botId,
  environmentId = "",
}: {
  readonly service: URL;
  readonly botId: string;
  readonly environmentId?: string | undefined;
}) {
  const session = buildDesktopEnvironmentSession(service, environmentId);
  return (
    <EnvironmentContext value={session}>
      <div
        data-slot="desktop-bot-surface"
        className="absolute inset-0 flex flex-col bg-surface-ground text-fg"
      >
        <BotChatView environmentId={environmentId} botId={botId} leading={null} />
      </div>
    </EnvironmentContext>
  );
}
