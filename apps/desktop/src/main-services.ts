import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { CORE_POWER_PATH, type CorePowerEventKind } from "@sigo/environment/contract";
import { readInstanceHolder } from "@sigo/host-daemon/instance-lock";
import type { HandoffPresence } from "@sigo/terminals/contract";
import { app, session, type BrowserWindow, type Session } from "electron";

import { DesktopAccount } from "./account.ts";
import { createTerminalClipboard } from "./clipboard-files.ts";
import { changeComputerService, computerServicePreferences } from "./computer-service.ts";
import { daemonProtocol } from "./daemon-protocol.ts";
import { readDevWorkbench, serveDevPage } from "./dev-workbench.ts";
import {
  HostDaemonClient,
  findServingHostDaemon,
  type OwnerSession,
} from "./host-daemon-client.ts";
import { HostDaemonEnvironment } from "./host-daemon-environment.ts";
import { HostDaemonManager } from "./host-daemon-manager.ts";
import { installHostDaemon } from "./install-host-daemon.ts";
import { LoginItem } from "./login-item.ts";
import { deviceName, testRestartDelay, type AgentRuntime } from "./main-agent.ts";
import { isWorkbench } from "./main-agent.ts";
import {
  accountChannels,
  hostDaemonChangedChannel,
  loginItemChannels,
  scheme,
} from "./main-constants.ts";
import { ManagedHostDaemon } from "./managed-host-daemon.ts";
import { officialService } from "./official-service.ts";
import { DesktopProcessLog } from "./process-log.ts";
import { QuitGuard } from "./quit-guard.ts";
import { forgetLegacyDeviceKeys } from "./relay-account.ts";
import { TerminalRecords } from "./terminal-records.ts";
import type { SigoTray } from "./tray.ts";
import { DesktopUnixDaemonConnection } from "./unix-daemon-connection.ts";
import { UnixHostDaemon } from "./unix-host-daemon.ts";
import { bridgeRendererMuxPort, bridgeRendererRecordsPort } from "./unix-mux-bridge.ts";
import { defaultProtoStateDirectory } from "./unix-socket-path.ts";
import type { DesktopUpdates } from "./updates.ts";
import { WorkbenchAssets } from "./workbench-assets.ts";
import { isApiPath } from "./workbench-paths.ts";
import { grantsWorkbenchPermission } from "./workbench-permissions.ts";
import { refuse, serveWorkbenchApi } from "./workbench-protocol.ts";

export interface DesktopWindow {
  view: BrowserWindow;
  lifetime: AbortController;
  hostDaemon: OwnerSession;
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
  readonly hostDaemon: ManagedHostDaemon | HostDaemonManager | UnixHostDaemon;
  readonly managedHost: ManagedHostDaemon | undefined;
  readonly legacy: HostDaemonManager | undefined;
  readonly unixHost: UnixHostDaemon | undefined;
  readonly hostDaemonClient: HostDaemonClient;
  readonly hostSession: OwnerSession;
  readonly environment: HostDaemonEnvironment;
  readonly account: DesktopAccount;
  readonly loginItem: LoginItem;
  readonly processLog: DesktopProcessLog;
  readonly desktopSession: Session;
  readonly records: TerminalRecords;
  readonly quitGuard: QuitGuard;
  readonly bundledRuntime: string;
  readonly hasBundledRuntime: boolean;
  readonly isDev: boolean;
  hostRequest(path: string, json: unknown, signal?: AbortSignal): Promise<unknown>;
  reportPresence(report: HandoffPresence): void;
  reportCorePower(event: CorePowerEventKind, at: number): void;
  workbenchAssets(): Promise<WorkbenchAssets>;
  discoveredRelay(): Promise<URL | undefined>;
  localUnavailable(): boolean;
  setSwitchingService(value: boolean): void;
}

export async function createDesktopServices(deps: DesktopServicesDeps): Promise<DesktopServices> {
  const { dev, agentRuntime, agentAccount } = deps;
  const protocolMode = daemonProtocol();
  const isProto = protocolMode === "proto";
  const stateDirectory = isProto
    ? defaultProtoStateDirectory()
    : process.env.SIGO_STATE_DIR || join(homedir(), ".sigo");
  const hostDaemonRestartDelayMs = testRestartDelay("SIGO_TEST_HOST_DAEMON_RESTART_MS");
  let offlineAssets = false;
  // Cached per active Account Service so CSP matches its discovered Relay origin.
  let assets: Promise<WorkbenchAssets> | undefined;
  const processLog = new DesktopProcessLog();

  const bundledRuntime = join(process.resourcesPath, "host-daemon", "sigo");
  // Windows and unpackaged builds retain their existing foreground lifecycle. Unsigned macOS
  // preview packages omit the runtime and exercise the same baseline.
  const hasBundledRuntime =
    !isProto && app.isPackaged && process.platform !== "win32" && existsSync(bundledRuntime);
  const attachToForeground =
    !isProto && !dev && !app.isPackaged && process.env.SIGO_DESKTOP_DAEMON_MODE === "external";
  const managed = hasBundledRuntime || attachToForeground;
  const installedRuntime = join(homedir(), ".sigo", "runtime", "current", "sigo");
  const controlExecutable = hasBundledRuntime
    ? bundledRuntime
    : attachToForeground && existsSync(installedRuntime)
      ? installedRuntime
      : undefined;
  const computerPreferences = controlExecutable
    ? await computerServicePreferences(app.getPath("userData"), stateDirectory)
    : undefined;
  const installManagedService = (signal: AbortSignal) =>
    hasBundledRuntime
      ? installHostDaemon({
          executable: bundledRuntime,
          stateDirectory,
          service: officialService(),
          signal,
        })
      : Promise.resolve();
  const probe = (signal: AbortSignal) =>
    findServingHostDaemon(stateDirectory, signal, app.getVersion(), protocolMode);

  const loginItem = new LoginItem({
    onChange: () => deps.getWindow()?.view.webContents.send(loginItemChannels.changed),
  });

  const unixConnection = isProto
    ? new DesktopUnixDaemonConnection({ stateDirectory, appVersion: app.getVersion() })
    : undefined;
  const unixHost = unixConnection
    ? new UnixHostDaemon({ connection: unixConnection, onChange: onHostDaemonChange })
    : undefined;
  const legacy =
    isProto || managed
      ? undefined
      : new HostDaemonManager(fileURLToPath(new URL("./host-daemon-process.js", import.meta.url)), {
          appVersion: app.getVersion(),
          onStateChange: onHostDaemonChange,
          onDiagnostic: (event) => processLog.recordHostDaemon(event),
          probe,
          ...(hostDaemonRestartDelayMs !== undefined && {
            restartDelayMs: hostDaemonRestartDelayMs,
          }),
        });
  const managedHost = managed
    ? new ManagedHostDaemon({
        probe,
        readHolder: () => readInstanceHolder(stateDirectory),
        install: installManagedService,
        onChange: onHostDaemonChange,
        ...(controlExecutable &&
          computerPreferences && {
            controls: {
              ...computerPreferences,
              async command(action, signal) {
                if (action === "uninstall") {
                  loginItem.set(false);
                  deps.getWindow()?.view.webContents.send(loginItemChannels.changed);
                }
                await changeComputerService({
                  executable: controlExecutable,
                  stateDirectory,
                  service: officialService(),
                  action,
                  signal,
                });
              },
              ...(!hasBundledRuntime && {
                start: (signal) =>
                  changeComputerService({
                    executable: controlExecutable,
                    stateDirectory,
                    service: officialService(),
                    action: "start",
                    signal,
                  }),
              }),
            },
          }),
      })
    : undefined;
  const hostDaemon = unixHost ?? managedHost ?? legacy!;
  function onHostDaemonChange() {
    deps.getWindow()?.view.webContents.send(hostDaemonChangedChannel, hostDaemon.serving);
    deps.refreshTray();
    if (hostDaemon.serving && offlineAssets) {
      offlineAssets = false;
      assets = undefined;
    }
    if (hostDaemon.serving && presence) reportPresence(presence);
  }
  // One Environment service per computer (ADR-0014): the workbench window and main process are both Local owner clients of Host daemon, and the main process holds no Environment state.
  // When a CLI Host daemon is already serving the same state directory, Desktop still connects to it via local credentials (external).
  const hostDaemonClient = new HostDaemonClient({
    stateDirectory,
    appVersion: app.getVersion(),
    protocol: protocolMode,
    ...(unixConnection && { unixConnection }),
    // In dev mode, `pnpm dev` runs Host daemon on this state directory: connect directly without waiting for host state.
    whenServing: (signal) => (dev ? Promise.resolve() : hostDaemon.whenServing(signal)),
  });
  /** Session for the main process's own requests (computer away state, clearing focus on window close, Environment id, Account linking). */
  const hostSession = hostDaemonClient.session();
  // Query Host daemon for Environment id and Account linking: the main process never reads or writes the Environment state directory directly (ADR-0014).
  const environment = new HostDaemonEnvironment(hostSession);
  async function hostRequest(path: string, json: unknown, signal = AbortSignal.timeout(20_000)) {
    const response = await hostSession.fetch({
      method: "POST",
      path,
      contentType: "application/json",
      body: new TextEncoder().encode(JSON.stringify(json)),
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Host daemon ${path} ${response.status}`);
    }
    const body: unknown = await response.json();
    return body;
  }
  /** Latest computer away state (from powerMonitor); re-reported after Host daemon restarts. */
  let presence: HandoffPresence | undefined;
  function reportPresence(report: HandoffPresence) {
    presence = report;
    hostRequest("/api/handoff/presence", report).catch((error: unknown) => console.error(error));
  }
  /** Notify Host daemon of system suspend/resume so it pauses heartbeats and re-verifies the local core session immediately on wake (SIGO-257). */
  function reportCorePower(event: CorePowerEventKind, at: number) {
    hostRequest(CORE_POWER_PATH, { event, at }).catch((error: unknown) => console.error(error));
  }
  // Do not host a second Host daemon in dev mode: it would race for the state directory with the dev runner's Host daemon (e.g. during dev Host daemon restarts).
  if (!dev || unixHost) void hostDaemon.launch();
  // Only a Desktop-owned utility process needs to stop before the UI exits.
  const quitGuard = new QuitGuard({
    needsConfirmation: () => !!legacy && deps.getTray()?.status.kind === "online",
    beforeExit: async () => {
      if (legacy) await legacy.stop();
      else if (managedHost?.serving)
        await hostRequest(
          "/api/handoff/presence",
          { away: true, at: Date.now() },
          AbortSignal.timeout(750),
        ).catch(() => undefined);
    },
    beforeNormalQuit: () => deps.getUpdates()?.applyDownloadedUpdateOnQuit() ?? false,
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
    return managedHost !== undefined && !managedHost.serving;
  }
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
  // Terminal data channel (ADR-0028, SIGO-289): directly to Host daemon via MessagePort when managed, or directly from the worker over loopback WebSocket when unmanaged;
  // the main process only hands off the port or injects the handshake cookie and never touches terminal bytes.
  const records = new TerminalRecords({
    ...(unixConnection && {
      openUnixMux: async (port, lifetime) => {
        await bridgeRendererMuxPort(port, unixConnection, lifetime);
        return true;
      },
      openUnixRecords: (port, lifetime) =>
        bridgeRendererRecordsPort(port, unixConnection, lifetime),
    }),
    openHostedSecureChannel: (port, cookie) => legacy?.openSecureChannel(port, cookie) ?? false,
    openHosted: (port, cookie) => legacy?.openRecords(port, cookie) ?? false,
    openHostedFiles: (port, cookie) => legacy?.openFiles(port, cookie) ?? false,
    openHostedConversations: (port, cookie) => legacy?.openConversations(port, cookie) ?? false,
    window: () => {
      const current = deps.getWindow();
      return (
        current && {
          contents: current.view.webContents,
          owner: current.hostDaemon,
          lifetime: current.lifetime.signal,
        }
      );
    },
    relay: discoveredRelay,
    service: () => account.service,
  });
  records.install(desktopSession);
  desktopSession.protocol.handle(scheme, async (request) => {
    const current = deps.getWindow();
    const url = new URL(request.url);
    // Window identity: this protocol only serves the currently open workbench window (sole user of this session partition); reject once closed.
    if (!current || current.lifetime.signal.aborted || !isWorkbench(request.url))
      return refuse(403);
    // `/api/` is the sole non-page prefix in this protocol: all other GETs are pages or static files, falling back to the SPA shell when missing.
    if (!isApiPath(url.pathname)) {
      if (request.method !== "GET") return refuse(405);
      // Dev mode: forward pages and static files to Vite (HMR); packaged builds never enter here.
      if (dev)
        return serveDevPage(request, dev.webOrigin, await discoveredRelay(), account.service);
      try {
        return await (await workbenchAssets()).serve(url.pathname);
      } catch (error: unknown) {
        // Host daemon stayed unavailable: local Environment cannot be identified, so let the page reload and retry later.
        console.error(error);
        return refuse(503);
      }
    }
    // Local APIs are forwarded to Host daemon (ADR-0011, ADR-0014); other Environments are opened by the renderer via Relay.
    if (localUnavailable()) return refuse(503);
    return serveWorkbenchApi(request, current);
  });

  return {
    stateDirectory,
    hostDaemon,
    managedHost,
    legacy,
    unixHost,
    hostDaemonClient,
    hostSession,
    environment,
    account,
    loginItem,
    processLog,
    desktopSession,
    records,
    quitGuard,
    bundledRuntime,
    hasBundledRuntime,
    isDev: dev !== undefined,
    hostRequest,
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
