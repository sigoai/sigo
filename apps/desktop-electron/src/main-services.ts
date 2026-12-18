import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import type { CorePowerEventKind } from "@sigo/environment/contract";
import type { HandoffPresence } from "@sigo/terminals/contract";
import { app, session, type BrowserWindow, type Session } from "electron";

import { DesktopAccount } from "./account.ts";
import { createTerminalClipboard } from "./clipboard-files.ts";
import { serializeDaemonState } from "./daemon-connection-state.ts";
import { readDevWorkbench, serveDevPage } from "./dev-workbench.ts";
import { HostDaemonEnvironment } from "./host-daemon-environment.ts";
import { LoginItem } from "./login-item.ts";
import { LoopbackSocketGuard } from "./loopback-socket-guard.ts";
import { deviceName, testRestartDelay, type AgentRuntime } from "./main-agent.ts";
import { isWorkbench } from "./main-agent.ts";
import {
  accountChannels,
  daemonStateChannels,
  hostDaemonChangedChannel,
  loginItemChannels,
  scheme,
} from "./main-constants.ts";
import { createDesktopHostDaemon } from "./main-host-daemon.ts";
import type { ManagedHostDaemon } from "./managed-host-daemon.ts";
import { officialService } from "./official-service.ts";
import { QuitGuard } from "./quit-guard.ts";
import { forgetLegacyDeviceKeys } from "./relay-account.ts";
import { SecureChannelBridge } from "./secure-channel-bridge.ts";
import type { SigoTray } from "./tray.ts";
import type { DesktopUnixDaemonConnection } from "./unix-daemon-connection.ts";
import type { UnixHostDaemon } from "./unix-host-daemon.ts";
import { bridgeRendererMuxPort } from "./unix-mux-bridge.ts";
import { defaultProtoStateDirectory } from "./unix-socket-path.ts";
import type { DesktopUpdates } from "./updates.ts";
import { WorkbenchAssets } from "./workbench-assets.ts";
import { grantsWorkbenchPermission } from "./workbench-permissions.ts";
import { serveWorkbench } from "./workbench-protocol.ts";
import type { StartupDaemon } from "./workbench-startup.ts";

export interface DesktopWindow {
  view: BrowserWindow;
  lifetime: AbortController;
  terminalClipboard: ReturnType<typeof createTerminalClipboard>;
  screenshotRequests: Map<string, AbortController>;
}

export interface DesktopServicesDeps {
  readonly dev: ReturnType<typeof readDevWorkbench>;
  readonly agentRuntime: AgentRuntime | undefined;
  readonly agentAccount: import("./agent-session.ts").AgentAccount | undefined;
  getWindow(): DesktopWindow | undefined;
  getTray(): SigoTray | undefined;
  getUpdates(): DesktopUpdates | undefined;
  refreshTray(): void;
}

export interface DesktopServices {
  readonly stateDirectory: string;
  readonly hostDaemon: ManagedHostDaemon | UnixHostDaemon;
  readonly managedHost: ManagedHostDaemon | undefined;
  readonly unixHost: UnixHostDaemon | undefined;
  /** The shared Unix socket connection to Host daemon. */
  readonly unixConnection: DesktopUnixDaemonConnection;
  /** What a new window needs to know about Host daemon before it can open the workbench. */
  readonly startupDaemon: StartupDaemon;
  readonly environment: HostDaemonEnvironment;
  readonly account: DesktopAccount;
  readonly loginItem: LoginItem;
  readonly desktopSession: Session;
  readonly secureChannel: SecureChannelBridge;
  readonly quitGuard: QuitGuard;
  readonly bundledRuntime: string;
  readonly hasBundledRuntime: boolean;
  readonly isDev: boolean;
  reportPresence(report: HandoffPresence): void;
  reportCorePower(event: CorePowerEventKind, at: number): void;
  workbenchAssets(): Promise<WorkbenchAssets>;
  discoveredRelay(): Promise<URL | undefined>;
  localUnavailable(): boolean;
  setSwitchingService(value: boolean): void;
}

export async function createDesktopServices(deps: DesktopServicesDeps): Promise<DesktopServices> {
  const { dev, agentRuntime, agentAccount } = deps;
  const stateDirectory = defaultProtoStateDirectory();
  const hostDaemonRestartDelayMs = testRestartDelay("SIGO_TEST_HOST_DAEMON_RESTART_MS");
  let offlineAssets = false;
  // Cached per active Account Service so CSP matches its discovered Relay origin.
  let assets: Promise<WorkbenchAssets> | undefined;

  const loginItem = new LoginItem({
    onChange: () => deps.getWindow()?.view.webContents.send(loginItemChannels.changed),
  });

  const { bundledRuntime, hasBundledRuntime, unixConnection, unixHost, managedHost, hostDaemon } =
    await createDesktopHostDaemon({
      stateDirectory,
      isDev: dev !== undefined,
      restartDelayMs: hostDaemonRestartDelayMs,
      loginItem,
      onHostDaemonChange,
      notifyLoginItemChanged: () =>
        deps.getWindow()?.view.webContents.send(loginItemChannels.changed),
    });
  function onHostDaemonChange() {
    deps.getWindow()?.view.webContents.send(hostDaemonChangedChannel, hostDaemon.serving);
    deps.refreshTray();
    if (hostDaemon.serving && offlineAssets) {
      offlineAssets = false;
      assets = undefined;
    }
  }
  unixConnection.onStateChange((state) => {
    deps
      .getWindow()
      ?.view.webContents.send(daemonStateChannels.changed, serializeDaemonState(state));
    // Host daemon does not persist presence, so every new connection reports it again, even after a silent restart.
    if (state.status === "connected" && presence) reportPresence(presence);
  });
  // Every main-process call to Host daemon: the main process never reads or writes the Environment state directory directly (ADR-0014).
  const environment = new HostDaemonEnvironment(unixConnection);
  /** Latest computer away state (from powerMonitor); re-reported after Host daemon restarts. */
  let presence: HandoffPresence | undefined;
  function reportPresence(report: HandoffPresence) {
    presence = report;
    environment.reportPresence(report).catch((error: unknown) => console.error(error));
  }
  /** Notify Host daemon of system suspend/resume so it pauses heartbeats and re-verifies the local core session immediately on wake (SIGO-257). */
  function reportCorePower(event: CorePowerEventKind, at: number) {
    environment.reportCorePower(event, at).catch((error: unknown) => console.error(error));
  }
  // Do not host a second Host daemon in dev mode: it would race for the state directory with the dev runner's Host daemon (e.g. during dev Host daemon restarts).
  if (!dev || unixHost) hostDaemon.launch();
  // Only a Desktop-owned foreground Host daemon process needs confirmation and shutdown before the UI exits.
  const quitGuard = new QuitGuard({
    needsConfirmation: () =>
      Boolean(unixHost?.ownsChild) && deps.getTray()?.status.kind === "online",
    beforeExit: async () => {
      if (unixHost?.ownsChild) await unixHost.stop();
      else if (managedHost?.serving)
        await environment
          .reportPresence({ away: true, at: Date.now() }, AbortSignal.timeout(750))
          .catch(() => undefined);
    },
    beforeNormalQuit: () => deps.getUpdates()?.applyDownloadedUpdateOnQuit() ?? false,
    onUpdateFailed: () => {
      hostDaemon.launch();
      if (presence && hostDaemon.serving) reportPresence(presence);
    },
  });

  const account = new DesktopAccount({
    service: agentRuntime ? agentRuntime.service : officialService(),
    ...(agentRuntime &&
      agentAccount && { agent: { token: agentRuntime.token, account: agentAccount } }),
    environment: {
      id: async () => (await environment.local()).id,
      name: async () =>
        environment
          .local()
          .then((local) => local.name)
          .catch(() => deviceName()),
      linkStatus: (signal) => environment.linkStatus(signal),
      link: (service, bearer) => environment.link(service, bearer),
    },
    onServiceChange: () => {
      assets = undefined;
    },
    onChange: (endedOrigin) => {
      // Agent mode never registers a login item: an unpackaged run would register the generic Electron app.
      if (!agentRuntime) loginItem.followAccount(account.signedIn);
      if (!switchingService || endedOrigin)
        deps.getWindow()?.view.webContents.send(accountChannels.changed, endedOrigin);
      deps.refreshTray();
    },
  });
  let switchingService = false;
  // Other Environments under the Account are opened by the renderer via Web's Relay client (SIGO-167): the main process holds no device keys, so delete any pre-upgrade file.
  forgetLegacyDeviceKeys(app.getPath("userData"));
  if (!agentRuntime) loginItem.followAccount(account.signedIn);

  function localUnavailable() {
    return !hostDaemon.serving;
  }
  const startupDaemon: StartupDaemon = {
    get serving() {
      return hostDaemon.serving;
    },
    get intentionallyOffline() {
      return managedHost?.intentionallyOffline ?? false;
    },
    get needsUpdate() {
      const { state } = unixConnection;
      // The managed service updates itself first (ADR-0068); every other mismatch waits for the person.
      return state.status === "incompatible" && (state.updateTarget === "client" || !managedHost);
    },
    whenServing: (signal) => hostDaemon.whenServing(signal),
    onChange: (listener) => unixConnection.onStateChange(listener),
  };
  // The SPA shell includes the local environment marker (same format as Host daemon's hosted local page): the local Environment id is provided via the page, not a Host API.
  // The id is fetched from Host daemon when first serving a page (waiting until Host daemon is serving), then remains constant.
  function workbenchAssets() {
    if (assets) return assets;
    const offline = localUnavailable();
    offlineAssets = offline;
    const built: Promise<WorkbenchAssets> = Promise.all([
      offline ? undefined : environment.local(),
      offline ? undefined : discoveredRelay(),
    ]).then(
      ([local, relay]) => {
        // Discovery failed: serve this page without a Relay source and read discovery again for the next page load.
        if (!offline && account.service && !relay && assets === built) assets = undefined;
        return new WorkbenchAssets(
          dirname(fileURLToPath(import.meta.resolve("@sigo/web/assets"))),
          {
            ...(relay && { relay }),
            ...(account.service && { service: account.service }),
            ...(local && { environmentId: local.id }),
          },
        );
      },
      (error: unknown) => {
        if (assets === built) assets = undefined;
        throw error;
      },
    );
    assets = built;
    return built;
  }

  /** Relay origin from the active Service's discovery, or undefined when local-only or discovery is unavailable (logged). */
  function discoveredRelay(): Promise<URL | undefined> {
    return account.relayOrigin().catch((error: unknown) => {
      console.error(error);
      return undefined;
    });
  }

  const desktopSession = session.fromPartition("persist:sigo-workbench");
  // Only allow local font reads for the terminal renderer (SIGO-187); deny all other permissions.
  desktopSession.setPermissionRequestHandler((_contents, permission, callback, details) =>
    callback(grantsWorkbenchPermission(permission, details.requestingUrl, isWorkbench)),
  );
  desktopSession.setPermissionCheckHandler((_contents, permission, origin) =>
    grantsWorkbenchPermission(permission, origin, isWorkbench),
  );
  const secureChannel = new SecureChannelBridge((port, lifetime) =>
    bridgeRendererMuxPort(port, unixConnection, lifetime),
  );
  new LoopbackSocketGuard({
    contentsId: () => {
      const current = deps.getWindow();
      return current && !current.lifetime.signal.aborted ? current.view.webContents.id : undefined;
    },
    relay: discoveredRelay,
    service: () => account.service,
    ...(dev && { devWebOrigin: new URL(dev.webOrigin) }),
  }).install(desktopSession);
  desktopSession.protocol.handle(scheme, (request) => {
    const current = deps.getWindow();
    return serveWorkbench(request, {
      // Window identity: this protocol only serves the currently open workbench window (sole user of this session partition); reject once closed.
      authorized: Boolean(current && !current.lifetime.signal.aborted && isWorkbench(request.url)),
      // Dev mode: forward pages and static files to Vite (HMR); packaged builds never enter here.
      servePage: async (page, pathname) =>
        dev
          ? serveDevPage(page, dev.webOrigin, await discoveredRelay(), account.service)
          : (await workbenchAssets()).serve(pathname),
    });
  });

  return {
    stateDirectory,
    hostDaemon,
    managedHost,
    unixHost,
    unixConnection,
    startupDaemon,
    environment,
    account,
    loginItem,
    desktopSession,
    secureChannel,
    quitGuard,
    bundledRuntime,
    hasBundledRuntime,
    isDev: dev !== undefined,
    reportPresence,
    reportCorePower,
    workbenchAssets,
    discoveredRelay,
    localUnavailable,
    setSwitchingService(value) {
      switchingService = value;
    },
  };
}
