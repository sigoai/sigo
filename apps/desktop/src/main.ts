import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { readLocalCredential } from "@sigo/access/server";
import {
  DESKTOP_PROTOCOL,
  DESKTOP_WORKBENCH_HOST,
  DESKTOP_WORKBENCH_SCHEME,
} from "@sigo/accounts/contract";
import { CORE_POWER_PATH, type CorePowerEventKind } from "@sigo/environment/contract";
import { readInstanceHolder } from "@sigo/host-daemon/instance-lock";
import { terminalReferenceSchema, type HandoffPresence } from "@sigo/terminals/contract";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  powerMonitor,
  protocol,
  screen,
  session,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from "electron";
import { z } from "zod";

import { DesktopAccount } from "./account.ts";
import {
  agentExpiryWarning,
  agentFailureMessage,
  agentReadyLine,
  readAgentLaunch,
  signInWithToken,
  type AgentAccount,
  type AgentLaunch,
} from "./agent-session.ts";
import {
  clipboardFileId,
  createTerminalClipboard,
  terminalClipboardMode,
} from "./clipboard-files.ts";
import {
  changeComputerService,
  computerServiceActionSchema,
  computerServicePreferences,
} from "./computer-service.ts";
import { parseWorkspaceJoinDeepLink, workspaceJoinWorkbenchUrl } from "./deep-links.ts";
import { watchPresence } from "./desktop-presence.ts";
import { readDevWorkbench, serveDevPage } from "./dev-workbench.ts";
import { externalLinkTarget } from "./external-links.ts";
import {
  HostDaemonClient,
  findServingHostDaemon,
  type OwnerSession,
} from "./host-daemon-client.ts";
import { HostDaemonEnvironment } from "./host-daemon-environment.ts";
import { HostDaemonManager } from "./host-daemon-manager.ts";
import { installHostDaemon, installSigoCommand } from "./install-host-daemon.ts";
import { openLocalFileInEditor, revealLocalFileInFolder } from "./local-file-actions.ts";
import { launchedAtLogin, LoginItem } from "./login-item.ts";
import { ManagedHostDaemon } from "./managed-host-daemon.ts";
import { officialService } from "./official-service.ts";
import { DesktopProcessLog } from "./process-log.ts";
import { QuitGuard } from "./quit-guard.ts";
import { forgetLegacyDeviceKeys, issueRelayGrant, readRelayCredential } from "./relay-account.ts";
import { stageScreenshotDrop } from "./screenshot-drop.ts";
import { createDesktopShortcutMenu, shortcutChannels } from "./shortcuts.ts";
import {
  conversationsChannels,
  filesChannels,
  TerminalRecords,
  terminalRecordsChannels,
  secureChannels,
} from "./terminal-records.ts";
import { managedTrayStatus, SigoTray, trayStatus, trayUpdateAction } from "./tray.ts";
import { DesktopUpdateHandoff } from "./update-handoff.ts";
import { resolveUpdateOrigin } from "./update-manifest.ts";
import { captureUpdateWindow, fitRestoredWindow } from "./update-window.ts";
import { createElectronUpdaterAdapter } from "./updater-adapter.ts";
import {
  DesktopUpdates,
  resolveAppVersion,
  resolveStartupCheckDelayMs,
  updateChannels,
} from "./updates.ts";
import { WorkbenchAssets } from "./workbench-assets.ts";
import { isApiPath } from "./workbench-paths.ts";
import { grantsWorkbenchPermission } from "./workbench-permissions.ts";
import { refuse, serveWorkbenchApi } from "./workbench-protocol.ts";

/** How long a window waits for the managed Host daemon before it shows This computer Settings. */
const managedStartupGraceMs = 10_000;

const scheme = DESKTOP_WORKBENCH_SCHEME;
const host = DESKTOP_WORKBENCH_HOST;
const workbenchUrl = `${scheme}://${host}/`;
const UPDATE_IDLE_SECONDS = 15 * 60;
const UPDATE_IDLE_POLL_MS = 5_000;
const accountChannels = {
  state: "account-state",
  signIn: "account-sign-in",
  openBrowserAgain: "account-open-browser-again",
  cancel: "account-cancel-sign-in",
  signOut: "account-sign-out",
  setService: "account-set-service",
  serviceOrigin: "account-service-origin",
  environments: "account-environments",
  removeEnvironment: "account-remove-environment",
  issueAddDeviceLogin: "account-issue-add-device-login",
  cancelAddDeviceLogin: "account-cancel-add-device-login",
  changed: "account-changed",
} as const;
/** Host daemon lifecycle event (Host capability): pushed to the window when serving state changes so it reconnects terminal streams and re-reports focus. */
const hostDaemonChangedChannel = "host-daemon-changed";
const loginItemChannels = {
  state: "login-item-state",
  set: "login-item-set",
  changed: "login-item-changed",
} as const;
const relayChannels = {
  origin: "relay-origin",
  credential: "relay-credential",
  grant: "relay-grant",
  cloudRequest: "cloud-request",
} as const;

/** Name Desktop reports when enrolling as a device on other Environments: this computer's hostname (same source as in "My computers"). */
function deviceName() {
  return hostname().slice(0, 64) || "Sigo";
}

function isWorkbench(url: string) {
  const parsed = URL.parse(url);
  return (
    parsed?.protocol === scheme + ":" &&
    parsed.host === host &&
    !parsed.username &&
    !parsed.password
  );
}

protocol.registerSchemesAsPrivileged([
  {
    scheme,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      codeCache: true,
    },
  },
]);

// Unpackaged runs use a separate name so Electron's macOS keychain item ("<name> Safe Storage") is not
// created by the unsigned dev binary and later locked against the signed release app.
app.setName(app.isPackaged ? "Sigo" : "Sigo Dev");

// `pnpm dev:desktop` (SIGO-168): pages come from Vite and userData lives in the dev instance directory so single-instance lock does not collide with daily Sigo.
const dev = readDevWorkbench(process.env, app.isPackaged);
if (dev) {
  app.setPath("userData", dev.userData);
  // Electron only closes windows on SIGTERM and tray apps stay resident after closing windows; force quit when the dev runner stops Desktop.
  process.once("SIGTERM", () => app.quit());
}

// Agent mode (`pnpm dev:desktop --agent`, SIGO-538): unpackaged only. SIGO_TOKEN is read once into main-process memory and
// removed from the environment so the Host daemon utility process and any other child never inherit it.
const agentLaunch = readAgentLaunch(process.argv, process.env, app.isPackaged);
delete process.env["SIGO_TOKEN"];
if (agentLaunch && !agentLaunch.ok) {
  console.error(agentFailureMessage(agentLaunch.reason));
  app.exit(1);
} else if (agentLaunch && !app.commandLine.hasSwitch("remote-debugging-port")) {
  // Agents attach over CDP: let Chromium pick a free port and read it back from DevToolsActivePort.
  app.commandLine.appendSwitch("remote-debugging-port", "0");
}
const agent = agentLaunch?.ok ? agentLaunch : undefined;

// Deep links (sign-in callbacks) and second launches are handed to the running instance; macOS open-url may arrive before ready, so queue them.
const deepLinks: string[] = [];
let deliverDeepLink: ((url: string) => void) | undefined;
function receiveDeepLink(url: string) {
  if (deliverDeepLink) deliverDeepLink(url);
  else deepLinks.push(url);
}
function findDeepLink(argv: readonly string[]) {
  return argv.find((arg) => arg.startsWith(DESKTOP_PROTOCOL + ":"));
}

/** Take the single-instance lock, queue deep links, and start once Electron is ready. */
function launch() {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on("open-url", (event, url) => {
    event.preventDefault();
    receiveDeepLink(url);
  });
  const initial = findDeepLink(process.argv);
  if (initial) deepLinks.push(initial);
  void app
    .whenReady()
    .then(start)
    .catch((error: unknown) => {
      console.error(error);
      app.exit(1);
    });
}

// A failed agent launch is already exiting above: it never takes the single-instance lock or starts.
if (agentLaunch?.ok !== false) launch();

function testRestartDelay(envName: string): number | undefined {
  if (app.isPackaged) return undefined;
  const raw = process.env[envName];
  if (!raw) return undefined;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 30_000 ? parsed : undefined;
}

/** Verify SIGO_TOKEN with the Service before anything else starts; exits non-zero when it is rejected or unreachable. */
async function agentSignIn(launch: Extract<AgentLaunch, { ok: true }>) {
  const signedIn = await signInWithToken(launch.service, launch.token);
  if (!signedIn.ok) {
    console.error(agentFailureMessage(signedIn.reason, launch.service));
    app.exit(1);
    return undefined;
  }
  const warning = agentExpiryWarning(signedIn.expiresAt, Date.now());
  if (warning) console.warn(warning);
  return signedIn.account;
}

/** CDP endpoint of this run: the explicit `--remote-debugging-port`, or the port Chromium picked (written to DevToolsActivePort). */
async function agentCdpEndpoint(): Promise<string> {
  const explicit = Number(app.commandLine.getSwitchValue("remote-debugging-port"));
  if (Number.isInteger(explicit) && explicit > 0) return `http://127.0.0.1:${explicit}`;
  const file = join(app.getPath("userData"), "DevToolsActivePort");
  for (let attempt = 0; attempt < 50; attempt++) {
    const port = Number(
      (await readFile(file, "utf8").catch(() => "")).split("\n", 1)[0]?.trim() || Number.NaN,
    );
    if (Number.isInteger(port) && port > 0) return `http://127.0.0.1:${port}`;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("DevToolsActivePort was not written.");
}

async function start() {
  const agentAccount = agent && (await agentSignIn(agent));
  if (agent && !agentAccount) return;
  const stateDirectory = process.env.SIGO_STATE_DIR || join(homedir(), ".sigo");
  const hostDaemonRestartDelayMs = testRestartDelay("SIGO_TEST_HOST_DAEMON_RESTART_MS");
  let offlineAssets = false;
  // Cached per active Account Service so CSP matches its discovered Relay origin.
  let assets: Promise<WorkbenchAssets> | undefined;

  // Current workbench window; declared early because host state callbacks may fire synchronously before a window opens.
  let window:
    | {
        view: BrowserWindow;
        lifetime: AbortController;
        hostDaemon: OwnerSession;
        terminalClipboard: ReturnType<typeof createTerminalClipboard>;
        screenshotRequests: Map<string, AbortController>;
      }
    | undefined;
  // Tray is created once Account is ready; earlier state changes are picked up by its initial refresh.
  let tray: SigoTray | undefined;
  let trayRevision = 0;
  // Tray status depends on both HostDaemonManager state and Account state; Account state is async, so apply only the latest refresh.
  async function refreshTray() {
    if (!tray) return;
    const revision = ++trayRevision;
    const computer = managedHost?.computerService;
    const immediate = managedTrayStatus(computer);
    if (immediate) {
      tray.show(immediate, computer);
      return;
    }
    if (computer) tray.show(tray.status, computer);
    try {
      const accountState = await account.state();
      if (revision !== trayRevision) return;
      const status =
        computer && accountState.kind === "signed_in" && accountState.link !== "linked"
          ? { kind: "attention" as const }
          : trayStatus(hostDaemon.state, accountState);
      tray.show(status, computer);
    } catch (error: unknown) {
      console.error(error);
    }
  }
  // Structured diagnostic log for the desktop main process: records Host daemon exits and restart recoveries, merged with Host daemon logs via IPC.
  const processLog = new DesktopProcessLog();

  const bundledRuntime = join(process.resourcesPath, "host-daemon", "sigo");
  // Windows and unpackaged builds retain their existing foreground lifecycle. Unsigned macOS
  // preview packages omit the runtime and exercise the same baseline.
  const hasBundledRuntime =
    app.isPackaged && process.platform !== "win32" && existsSync(bundledRuntime);
  const attachToForeground =
    !dev && !app.isPackaged && process.env.SIGO_DESKTOP_DAEMON_MODE === "external";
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
    findServingHostDaemon(stateDirectory, signal, app.getVersion());
  function onHostDaemonChange() {
    window?.view.webContents.send(hostDaemonChangedChannel, hostDaemon.serving);
    void refreshTray();
    if (hostDaemon.serving && offlineAssets) {
      offlineAssets = false;
      assets = undefined;
    }
    if (hostDaemon.serving && presence) reportPresence(presence);
  }
  const legacy = managed
    ? undefined
    : new HostDaemonManager(fileURLToPath(new URL("./host-daemon-process.js", import.meta.url)), {
        appVersion: app.getVersion(),
        onStateChange: onHostDaemonChange,
        onDiagnostic: (event) => processLog.recordHostDaemon(event),
        probe,
        ...(hostDaemonRestartDelayMs !== undefined && { restartDelayMs: hostDaemonRestartDelayMs }),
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
                  window?.view.webContents.send(loginItemChannels.changed);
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
  const hostDaemon = managedHost ?? legacy!;
  // One Environment service per computer (ADR-0014): the workbench window and main process are both Local owner clients of Host daemon, and the main process holds no Environment state.
  // When a CLI Host daemon is already serving the same state directory, Desktop still connects to it via local credentials (external).
  const hostDaemonClient = new HostDaemonClient({
    stateDirectory,
    appVersion: app.getVersion(),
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
  if (!dev) void hostDaemon.launch();
  // Declared early so QuitGuard can apply a verified downloaded update silently on normal exit.
  let updates: DesktopUpdates | undefined;
  // Only a Desktop-owned utility process needs to stop before the UI exits.
  const quitGuard = new QuitGuard({
    needsConfirmation: () => !!legacy && tray?.status.kind === "online",
    beforeExit: async () => {
      if (legacy) await legacy.stop();
      else if (managedHost?.serving)
        await hostRequest(
          "/api/handoff/presence",
          { away: true, at: Date.now() },
          AbortSignal.timeout(750),
        ).catch(() => undefined);
    },
    beforeNormalQuit: () => updates?.applyDownloadedUpdateOnQuit() ?? false,
  });

  let switchingService = false;

  // Launch-at-login toggle: follows Account state unless overridden by the user (on at sign-in, off at sign-out).
  const loginItem = new LoginItem({
    onChange: () => window?.view.webContents.send(loginItemChannels.changed),
  });
  const account = new DesktopAccount({
    service: agent ? agent.service : officialService(),
    ...(agent && agentAccount && { agent: { token: agent.token, account: agentAccount } }),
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
      if (!agent) loginItem.followAccount(account.signedIn);
      if (!switchingService || endedOrigin)
        window?.view.webContents.send(accountChannels.changed, endedOrigin);
      void refreshTray();
    },
  });
  // Other Environments under the Account are opened by the renderer via Web's Relay client (SIGO-167): the main process holds no device keys, so delete any pre-upgrade file.
  forgetLegacyDeviceKeys(app.getPath("userData"));
  if (!agent) loginItem.followAccount(account.signedIn);
  let pendingJoinUrl: string | undefined;
  let openJoinWindow: ((url: string) => void) | undefined;
  deliverDeepLink = (url) => {
    const join = parseWorkspaceJoinDeepLink(url);
    if (join) {
      const target = workspaceJoinWorkbenchUrl(workbenchUrl, join);
      if (openJoinWindow) openJoinWindow(target);
      else pendingJoinUrl = target;
      return;
    }
    void account.handleDeepLink(url);
  };
  for (const url of deepLinks.splice(0)) deliverDeepLink(url);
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
    openHostedSecureChannel: (port, cookie) => legacy?.openSecureChannel(port, cookie) ?? false,
    openHosted: (port, cookie) => legacy?.openRecords(port, cookie) ?? false,
    openHostedFiles: (port, cookie) => legacy?.openFiles(port, cookie) ?? false,
    openHostedConversations: (port, cookie) => legacy?.openConversations(port, cookie) ?? false,
    window: () =>
      window && {
        contents: window.view.webContents,
        owner: window.hostDaemon,
        lifetime: window.lifetime.signal,
      },
    relay: discoveredRelay,
    service: () => account.service,
  });
  records.install(desktopSession);
  desktopSession.protocol.handle(scheme, async (request) => {
    const current = window;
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

  function assertWorkbench(event: IpcMainEvent | IpcMainInvokeEvent) {
    if (
      !window ||
      event.sender !== window.view.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      !event.senderFrame ||
      !isWorkbench(event.senderFrame.url)
    )
      throw new Error("Invalid local workbench sender.");
  }
  function focusedWorkbench(event: IpcMainInvokeEvent) {
    assertWorkbench(event);
    const current = window;
    if (!current?.view.isFocused()) throw new Error("Workbench window is not focused.");
    return current;
  }
  ipcMain.handle("workbench-clipboard-read", (event, mode: unknown) =>
    focusedWorkbench(event).terminalClipboard.read(terminalClipboardMode.parse(mode)),
  );
  ipcMain.handle("workbench-clipboard-read-file", (event, selection: unknown, item: unknown) =>
    focusedWorkbench(event).terminalClipboard.readFile(
      clipboardFileId.parse(selection),
      clipboardFileId.parse(item),
    ),
  );
  ipcMain.handle("workbench-clipboard-read-text", (event) => {
    focusedWorkbench(event);
    return clipboard.readText();
  });
  ipcMain.handle("workbench-clipboard-write-text", (event, value: unknown) => {
    const current = focusedWorkbench(event);
    const text = z.string().parse(value);
    current.terminalClipboard.invalidate();
    return clipboard.writeText(text);
  });
  const screenshotRequestId = z.uuid();
  ipcMain.handle(
    "workbench-stage-screenshot",
    async (event, target: unknown, path: unknown, request: unknown) => {
      assertWorkbench(event);
      const current = window;
      if (!current || current.lifetime.signal.aborted)
        throw new Error("Workbench window is closed.");
      const id = screenshotRequestId.parse(request);
      if (current.screenshotRequests.has(id)) throw new Error("Screenshot request already exists.");
      const controller = new AbortController();
      current.screenshotRequests.set(id, controller);
      try {
        return await stageScreenshotDrop(
          environment,
          terminalReferenceSchema.parse(target),
          z.string().min(1).max(4096).parse(path),
          AbortSignal.any([current.lifetime.signal, controller.signal, AbortSignal.timeout(15000)]),
        );
      } finally {
        current.screenshotRequests.delete(id);
      }
    },
  );
  ipcMain.on("workbench-cancel-screenshot", (event, request: unknown) => {
    try {
      assertWorkbench(event);
    } catch {
      // Renderer cancellation may arrive after the Workbench has navigated or closed.
      return;
    }
    const id = screenshotRequestId.safeParse(request);
    if (id.success) window?.screenshotRequests.get(id.data)?.abort();
  });
  ipcMain.on(secureChannels.connect, (event, raw: unknown) => {
    try {
      assertWorkbench(event);
    } catch {
      return;
    }
    const request = z.guid().safeParse(raw);
    if (!window || !request.success) return;
    void records.connectSecureChannel(
      {
        contents: window.view.webContents,
        owner: window.hostDaemon,
        lifetime: window.lifetime.signal,
      },
      request.data,
    );
  });
  ipcMain.on(terminalRecordsChannels.connect, (event) => {
    try {
      assertWorkbench(event);
    } catch (error: unknown) {
      console.error(error);
      return;
    }
    if (!window) return;
    void records.connect({
      contents: window.view.webContents,
      owner: window.hostDaemon,
      lifetime: window.lifetime.signal,
    });
  });
  ipcMain.on(filesChannels.connect, (event) => {
    try {
      assertWorkbench(event);
    } catch (error: unknown) {
      console.error(error);
      return;
    }
    if (!window) return;
    void records.connectFiles({
      contents: window.view.webContents,
      owner: window.hostDaemon,
      lifetime: window.lifetime.signal,
    });
  });
  ipcMain.on(conversationsChannels.connect, (event) => {
    try {
      assertWorkbench(event);
    } catch (error: unknown) {
      console.error(error);
      return;
    }
    if (!window) return;
    void records.connectConversations({
      contents: window.view.webContents,
      owner: window.hostDaemon,
      lifetime: window.lifetime.signal,
    });
  });
  ipcMain.handle("desktop-file-open", (event, rawPath: unknown) => {
    assertWorkbench(event);
    return openLocalFileInEditor(rawPath, shell);
  });
  ipcMain.handle("desktop-file-reveal", (event, rawPath: unknown) => {
    assertWorkbench(event);
    return revealLocalFileInFolder(rawPath, shell);
  });
  ipcMain.handle(accountChannels.state, (event) => {
    assertWorkbench(event);
    return account.state();
  });
  ipcMain.handle(accountChannels.signIn, (event, provider?: unknown) => {
    assertWorkbench(event);
    return account.signIn(provider);
  });
  ipcMain.handle(accountChannels.openBrowserAgain, (event) => {
    assertWorkbench(event);
    return account.openBrowserAgain();
  });
  ipcMain.handle(accountChannels.cancel, (event) => {
    assertWorkbench(event);
    account.cancelSignIn();
  });
  ipcMain.handle(accountChannels.signOut, (event) => {
    assertWorkbench(event);
    return account.signOut();
  });
  ipcMain.on(accountChannels.serviceOrigin, (event) => {
    if (
      !window ||
      event.sender !== window.view.webContents ||
      event.senderFrame !== event.sender.mainFrame
    ) {
      event.returnValue = null;
      return;
    }
    event.returnValue = account.service?.origin ?? null;
  });
  ipcMain.handle(accountChannels.setService, async (event, address?: unknown) => {
    assertWorkbench(event);
    switchingService = true;
    let result;
    try {
      result = await account.setService(address);
    } finally {
      switchingService = false;
    }
    // Reload the workbench window when the active Service origin changes so the page receives the
    // rebuilt CSP `connect-src` header and fresh preload `service` origin without restarting Electron.
    if (result.ok && result.changed && window) {
      const contents = window.view.webContents;
      const started = new Promise<void>((resolve) => {
        contents.once("did-start-loading", () => resolve());
        contents.once("destroyed", () => resolve());
      });
      contents.reload();
      await started;
    }
    return result;
  });
  ipcMain.handle(accountChannels.environments, (event) => {
    assertWorkbench(event);
    return account.environments();
  });
  const removeEnvironmentSchema = z.object({
    environmentId: z.uuid(),
    generation: z.string().min(1).max(128),
  });
  ipcMain.handle(accountChannels.removeEnvironment, async (event, input: unknown) => {
    assertWorkbench(event);
    const { environmentId, generation } = removeEnvironmentSchema.parse(input);
    return (await account.removeEnvironment(environmentId, generation)) ?? "signed_out";
  });
  // Account material needed by the renderer to open other Environments under the Account via Relay (SIGO-167):
  // Bearer never leaves the main process; only expose the discovered Relay origin, a short-lived JWT for Relay admission, and a one-time grant signed for the renderer's device public key.
  ipcMain.handle(relayChannels.origin, async (event) => {
    assertWorkbench(event);
    return (await discoveredRelay())?.origin ?? null;
  });
  ipcMain.handle(relayChannels.credential, (event) => {
    assertWorkbench(event);
    return readRelayCredential(account);
  });
  ipcMain.handle(relayChannels.grant, (event, environmentId: unknown, key: unknown) => {
    assertWorkbench(event);
    return issueRelayGrant(account, environmentId, key);
  });
  const cloudRequestSchema = z.object({
    method: z.enum(["GET", "POST", "PUT", "DELETE"]),
    path: z.string().min(1),
    body: z.string().optional(),
  });
  ipcMain.handle(relayChannels.cloudRequest, (event, raw: unknown) => {
    assertWorkbench(event);
    const parsed = cloudRequestSchema.safeParse(raw);
    if (!parsed.success) return undefined;
    return account.cloudRequest(parsed.data);
  });
  // One-time login handoff credential for "Add phone": the Account session stays in the main process (Host capability), while tickets are requested from Host daemon via API by the window.
  // Returns undefined when signed out or when this Environment is not linked to an Account.
  ipcMain.handle(accountChannels.issueAddDeviceLogin, async (event) => {
    assertWorkbench(event);
    const owner = await account.addDeviceAccount();
    const login = owner && (await account.issueAddDeviceLogin());
    if (!owner || !login) return undefined;
    return {
      service: owner.service.origin,
      account: owner.name,
      ...(owner.provider && { provider: owner.provider }),
      ...login,
    };
  });
  ipcMain.handle(accountChannels.cancelAddDeviceLogin, (event, token: unknown) => {
    assertWorkbench(event);
    if (typeof token !== "string") throw new Error("Invalid add-device login.");
    return account.cancelAddDeviceLogin(token);
  });

  // Handoff: the window reports the last focused Terminal via API; computer away state comes from powerMonitor and is reported by the main process via API.
  // watchPresence reports once at startup using the actual idle/locked state, then only on transitions. Host daemon uses this to distinguish "Desktop present" from
  // "CLI host / unattended" and decide whether to push Done notifications (only notify when away from computer).
  const stopPresence = watchPresence(reportPresence, reportCorePower);

  const livePreviewRequestSchema = z.object({
    title: z.string().trim().min(1).max(200),
    grantToken: z.string().min(16).max(512),
    redeemUrl: z.string().url().max(2048).optional(),
  });
  ipcMain.handle("desktop-open-live-preview", async (event, raw: unknown) => {
    assertWorkbench(event);
    const parsed = livePreviewRequestSchema.parse(raw);
    let redeemUrl: string;
    let allowedOrigin: string;
    let allowedPrefix: string;
    if (parsed.redeemUrl) {
      const target = new URL(parsed.redeemUrl);
      const isLoopback =
        target.protocol === "http:" &&
        (target.hostname === "127.0.0.1" || target.hostname === "localhost") &&
        target.pathname === "/preview/redeem";
      // Proxied previews are only redeemed on the Relay origin from Service discovery (ADR-0040), never another host.
      const isRelayPreview =
        !isLoopback &&
        target.origin === (await discoveredRelay())?.origin &&
        /^\/v1\/environments\/[^/]+\/preview\/redeem$/.test(target.pathname);
      if (!isLoopback && !isRelayPreview) {
        throw new Error("Invalid Live Preview redeem URL.");
      }
      redeemUrl = target.href;
      allowedOrigin = target.origin;
      allowedPrefix = isLoopback ? "/preview/" : target.pathname.replace(/\/redeem$/, "/");
    } else {
      const credential = readLocalCredential(stateDirectory);
      if (!credential) throw new Error("This computer is unavailable for Live Preview.");
      allowedOrigin = credential.origin.origin;
      allowedPrefix = "/preview/";
      redeemUrl = `${allowedOrigin}/preview/redeem?grant=${encodeURIComponent(parsed.grantToken)}`;
    }
    const previewSession = session.fromPartition(`live-preview-${randomUUID()}`, { cache: false });
    const previewWindow = new BrowserWindow({
      title: parsed.title,
      width: 1120,
      height: 760,
      webPreferences: {
        session: previewSession,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    previewWindow.webContents.setWindowOpenHandler(({ url }) => {
      const target = externalLinkTarget(url);
      if (target) void shell.openExternal(target).catch(() => undefined);
      return { action: "deny" };
    });
    previewWindow.webContents.on("will-navigate", (navEvent, url) => {
      const parsedNav = URL.parse(url);
      if (!parsedNav) {
        navEvent.preventDefault();
        return;
      }
      const matchesAllowed =
        parsedNav.origin === allowedOrigin && parsedNav.pathname.startsWith(allowedPrefix);
      // Host daemon's main loopback origin redirects `/preview/redeem` to its dedicated isolated loopback preview origin.
      const matchesIsolatedLoopback =
        allowedPrefix === "/preview/" &&
        parsedNav.protocol === "http:" &&
        parsedNav.hostname === "127.0.0.1" &&
        parsedNav.pathname.startsWith("/preview/");
      if (!matchesAllowed && !matchesIsolatedLoopback) {
        navEvent.preventDefault();
      }
    });
    void previewWindow.loadURL(redeemUrl).catch((error: unknown) => {
      console.error(error);
    });
  });

  ipcMain.handle("desktop-process-log", (event) => {
    assertWorkbench(event);
    return processLog.entries();
  });
  ipcMain.handle("computer-service-state", (event) => {
    assertWorkbench(event);
    return managedHost?.computerService ?? null;
  });
  ipcMain.handle("computer-service-action", (event, raw: unknown) => {
    assertWorkbench(event);
    const action = computerServiceActionSchema.safeParse(raw);
    return action.success ? (managedHost?.change(action.data) ?? false) : false;
  });
  ipcMain.handle(loginItemChannels.state, (event) => {
    assertWorkbench(event);
    return loginItem.state();
  });
  ipcMain.handle(loginItemChannels.set, (event, openAtLogin: unknown) => {
    assertWorkbench(event);
    return loginItem.set(openAtLogin);
  });

  let syncUpdateMenu: (() => void) | undefined;
  const resolvedUpdateOrigin = resolveUpdateOrigin(process.env.SIGO_UPDATES_URL);
  const updateHandoff = new DesktopUpdateHandoff(
    app.getPath("userData"),
    resolveAppVersion(app.getVersion(), app.isPackaged),
    isWorkbench,
  );
  let resumeTab: string | undefined;
  let resumeFrame:
    | { readonly png: Uint8Array; readonly tab: string | undefined; readonly show: () => void }
    | undefined;
  let installedReleaseNotes: string | undefined;
  const desktopUpdates = new DesktopUpdates({
    userData: app.getPath("userData"),
    appVersion: app.getVersion(),
    isPackaged: app.isPackaged,
    adapter: createElectronUpdaterAdapter({
      allowUnpackaged: !app.isPackaged && resolvedUpdateOrigin?.isOverride === true,
    }),
    async prepareInstall(update, relaunch) {
      const captured = relaunch && window && (await captureUpdateWindow(window.view, isWorkbench));
      return updateHandoff.prepare(update, captured || undefined);
    },
    quitForUpdate: async (install) => {
      try {
        return await quitGuard.quitForUpdate(install);
      } catch (error: unknown) {
        if (!dev) void legacy?.resume().catch((error: unknown) => console.error(error));
        if (!window) showWindow();
        throw error;
      }
    },
    openExternal: (url) => shell.openExternal(url),
    onChange: (snapshot) => {
      syncUpdateMenu?.();
      window?.view.webContents.send(updateChannels.changed, snapshot);
      if (
        snapshot.status === "downloaded" &&
        !snapshot.installFailed &&
        !BrowserWindow.getAllWindows().length
      )
        queueMicrotask(trySilentUpdate);
    },
  });
  updates = desktopUpdates;
  function trySilentUpdate() {
    if (!desktopUpdates.hasDownloadedUpdate()) return;
    const relaunch = BrowserWindow.getAllWindows().length > 0;
    void desktopUpdates.installSilently(relaunch, () =>
      relaunch
        ? window !== undefined &&
          BrowserWindow.getAllWindows().length === 1 &&
          powerMonitor.getSystemIdleTime() >= UPDATE_IDLE_SECONDS
        : BrowserWindow.getAllWindows().length === 0,
    );
  }
  const idleUpdateTimer = setInterval(trySilentUpdate, UPDATE_IDLE_POLL_MS);
  function syncTrayUpdate() {
    tray?.setUpdateAction(
      trayUpdateAction(desktopUpdates.state(), {
        download: () => void desktopUpdates.download(),
        install: () => void desktopUpdates.install(),
        openDownloadPage: () => void desktopUpdates.openDownloadPage(),
      }),
    );
  }
  const shortcutMenu = createDesktopShortcutMenu({
    updateItem: desktopUpdates.menuItem(),
    ...(hasBundledRuntime && {
      installCommand: () => {
        void installSigoCommand({
          executable: bundledRuntime,
          stateDirectory,
          service: officialService(),
          signal: AbortSignal.timeout(90_000),
        })
          .then(
            () =>
              dialog.showMessageBox({
                message: "Installed the sigo command",
                detail: "Run sigo from a shell with ~/.local/bin on PATH.",
              }),
            () =>
              dialog.showMessageBox({
                type: "error",
                message: "Could not install the sigo command",
                detail: "Check that ~/.local/bin is writable and has no other command named sigo.",
              }),
          )
          .catch((error: unknown) => console.error(error));
      },
    }),
  });
  syncUpdateMenu = () => {
    shortcutMenu.setUpdateItem(desktopUpdates.menuItem());
    syncTrayUpdate();
  };
  const stopUpdateScheduler = desktopUpdates.startScheduler({
    startupDelayMs: resolveStartupCheckDelayMs(app.isPackaged, process.env),
  });
  const onPowerResume = () => {
    desktopUpdates.handleSystemResume();
  };
  powerMonitor.on("resume", onPowerResume);
  ipcMain.handle(updateChannels.state, (event) => {
    assertWorkbench(event);
    return desktopUpdates.state();
  });
  ipcMain.handle(updateChannels.check, (event) => {
    assertWorkbench(event);
    return desktopUpdates.check({ manual: true });
  });
  ipcMain.handle(updateChannels.download, (event) => {
    assertWorkbench(event);
    return desktopUpdates.download();
  });
  ipcMain.handle(updateChannels.install, (event) => {
    assertWorkbench(event);
    return desktopUpdates.install();
  });
  ipcMain.handle(updateChannels.setAutoDownload, (event, enabled: unknown) => {
    assertWorkbench(event);
    return desktopUpdates.setAutoDownload(enabled);
  });
  ipcMain.handle(updateChannels.dismissVersion, (event, version: unknown) => {
    assertWorkbench(event);
    return desktopUpdates.dismissVersion(version);
  });
  ipcMain.handle(updateChannels.openReleaseNotes, (event) => {
    assertWorkbench(event);
    return desktopUpdates.openReleaseNotes();
  });
  ipcMain.handle(updateChannels.openDownloadPage, (event) => {
    assertWorkbench(event);
    return desktopUpdates.openDownloadPage();
  });
  ipcMain.on(updateChannels.resumeTab, (event) => {
    try {
      assertWorkbench(event);
      const tab = resumeTab;
      resumeTab = undefined;
      event.returnValue = tab ?? null;
    } catch {
      event.returnValue = null;
    }
  });
  ipcMain.handle(updateChannels.resumeFrame, (event) => {
    assertWorkbench(event);
    return resumeFrame && { png: resumeFrame.png, tab: resumeFrame.tab };
  });
  ipcMain.handle(updateChannels.frameShown, (event) => {
    assertWorkbench(event);
    resumeFrame?.show();
  });
  ipcMain.handle(updateChannels.takeCompletion, (event) => {
    assertWorkbench(event);
    const completed = updateHandoff.takeCompletion();
    if (!completed) return undefined;
    installedReleaseNotes = completed.releaseNotesUrl;
    return { version: completed.version, hasReleaseNotes: installedReleaseNotes !== undefined };
  });
  ipcMain.handle(updateChannels.openInstalledReleaseNotes, (event) => {
    assertWorkbench(event);
    if (installedReleaseNotes) return shell.openExternal(installedReleaseNotes);
  });
  ipcMain.handle(shortcutChannels.snapshot, (event, raw: unknown) => {
    assertWorkbench(event);
    shortcutMenu.sync(raw);
  });
  ipcMain.handle(shortcutChannels.result, (event, raw: unknown) => {
    assertWorkbench(event);
    shortcutMenu.result(raw);
  });
  ipcMain.handle(shortcutChannels.zoom, (event, raw: unknown) => {
    assertWorkbench(event);
    shortcutMenu.zoom(raw);
  });

  function openWindow(initialUrl = workbenchUrl) {
    const pending = updateHandoff.takeWindow();
    const openedOffline = managedHost?.intentionallyOffline ?? false;
    const restored = !openedOffline && initialUrl === workbenchUrl ? pending : undefined;
    const { workArea } = restored
      ? screen.getDisplayMatching(restored.bounds)
      : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const width = Math.min(1280, workArea.width);
    const height = Math.min(900, workArea.height);
    const bounds = restored
      ? fitRestoredWindow(restored.bounds, workArea)
      : {
          width,
          height,
          x: workArea.x + Math.floor((workArea.width - width) / 2),
          y: workArea.y + Math.floor((workArea.height - height) / 2),
        };
    const view = new BrowserWindow({
      title: "Sigo",
      ...bounds,
      ...(restored?.frame && { show: false }),
      // MainCards board: no system title bar; traffic lights sit centered on the 44px title bar line (decision 0084).
      ...(process.platform === "darwin" && {
        titleBarStyle: "hiddenInset" as const,
        trafficLightPosition: { x: 18, y: 16 },
      }),
      webPreferences: {
        session: desktopSession,
        preload: fileURLToPath(new URL("./preload.cjs", import.meta.url)),
        // Local device name (Host Account session): renderer reports this computer's name when redeeming grants (SIGO-167).
        // The active Account Service origin is read dynamically from main during preload so switching servers updates on reload.
        additionalArguments: [`--sigo-device-name=${deviceName()}`],
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        ...(restored?.frame && { backgroundThrottling: false }),
      },
    });
    quitGuard.watch(view);
    const lifetime = new AbortController();
    // One Local owner session per window: independent takeover scope; its observation streams close with `lifetime` on window close.
    const terminalClipboard = createTerminalClipboard();
    window = {
      view,
      lifetime,
      hostDaemon: hostDaemonClient.session(),
      terminalClipboard,
      screenshotRequests: new Map(),
    };
    resumeTab = restored?.tab;
    let revealTimer: ReturnType<typeof setTimeout> | undefined;
    const restoreWindowMode = () => {
      if (restored?.maximized) view.maximize();
      if (restored?.fullScreen) view.setFullScreen(true);
    };
    if (restored?.frame) {
      const show = () => {
        if (view.isDestroyed() || !resumeFrame) return;
        resumeFrame = undefined;
        clearTimeout(revealTimer);
        view.show();
        restoreWindowMode();
        view.webContents.setBackgroundThrottling(true);
      };
      resumeFrame = {
        png: Uint8Array.from(Buffer.from(restored.frame, "base64")),
        tab: restored.tab,
        show,
      };
      revealTimer = setTimeout(show, 8_000);
    } else restoreWindowMode();
    view.on("blur", terminalClipboard.invalidate);
    view.webContents.on("did-start-navigation", (details) => {
      if (details.isMainFrame && !details.isSameDocument) terminalClipboard.invalidate();
    });
    view.webContents.on("render-process-gone", terminalClipboard.invalidate);
    view.once("closed", terminalClipboard.invalidate);
    // Never open new windows; web and mailto links clicked in a Terminal are handed to the system browser.
    view.webContents.setWindowOpenHandler(({ url }) => {
      const target = externalLinkTarget(url);
      if (target) void shell.openExternal(target).catch(() => undefined);
      return { action: "deny" };
    });
    shortcutMenu.attach(view);
    view.webContents.on("will-navigate", (event, url) => {
      if (!isWorkbench(url)) event.preventDefault();
    });
    view.once("closed", () => {
      lifetime.abort();
      window = undefined;
      clearTimeout(revealTimer);
      resumeFrame = undefined;
      resumeTab = undefined;
      // No focused Terminal once the window is closed.
      hostRequest("/api/handoff/focus", { terminal: null, since: Date.now() }).catch(
        (error: unknown) => console.error(error),
      );
    });
    void loadWorkbench(view, lifetime.signal, restored?.url ?? initialUrl).catch(
      (error: unknown) => {
        if (!lifetime.signal.aborted) console.error(error);
      },
    );
  }

  /** The local workbench needs a serving Host daemon; until then only local Settings can render. */
  function localUnavailable() {
    return managedHost !== undefined && !managedHost.serving;
  }

  /**
   * Never leave the window blank. A first managed start may briefly wait for an old Desktop or
   * signature checks, so allow a short grace period before showing This computer Settings, which
   * explains the service state and offers recovery. The workbench loads once the service serves.
   */
  async function loadWorkbench(view: BrowserWindow, signal: AbortSignal, targetUrl: string) {
    if (managedHost && !managedHost.serving) {
      if (!managedHost.intentionallyOffline)
        await Promise.race([
          managedHost.whenServing(signal),
          delay(managedStartupGraceMs, undefined, { signal }),
        ]);
      if (!managedHost.serving) {
        await view.loadURL(new URL("/?settings=general", workbenchUrl).href);
        await managedHost.whenServing(signal);
        // Reloading keeps This computer Settings open on top of the now available workbench.
        if (!signal.aborted) view.webContents.reload();
        return;
      }
    }
    await view.loadURL(targetUrl);
  }

  function showWindow() {
    if (quitGuard.restartingForUpdate) return;
    if (resumeFrame) return;
    if (!window) {
      openWindow();
      return;
    }
    if (window.view.isMinimized()) window.view.restore();
    window.view.focus();
  }
  openJoinWindow = (targetUrl: string) => {
    if (quitGuard.restartingForUpdate) return;
    if (!window) {
      openWindow(targetUrl);
      return;
    }
    if (window.view.isMinimized()) window.view.restore();
    window.view.focus();
    void window.view.loadURL(targetUrl).catch((error: unknown) => {
      if (window && !window.lifetime.signal.aborted) console.error(error);
    });
  };
  app.on("activate", showWindow);
  app.on("second-instance", (_event, argv) => {
    showWindow();
    const link = findDeepLink(argv);
    if (link) receiveDeepLink(link);
  });
  // Stay in the tray, or apply an already downloaded update without opening a new window.
  app.on("window-all-closed", trySilentUpdate);
  // Account state may take a moment from the Account service; initialize the tray as restarting, then refresh immediately with the actual status.
  tray = new SigoTray(
    { kind: "restarting" },
    {
      open: showWindow,
      quit: () => app.quit(),
      ...(managedHost && { computer: (action) => void managedHost.change(action) }),
    },
  );
  syncTrayUpdate();
  void refreshTray();
  app.once("will-quit", () => {
    managedHost?.detach();
    stopPresence();
    stopUpdateScheduler();
    clearInterval(idleUpdateTimer);
    powerMonitor.off("resume", onPowerResume);
    quitGuard.dispose();
  });
  // Do not open a window on login launch: only Host daemon runs in the background; open the workbench later from the Dock or tray.
  if (pendingJoinUrl) {
    openWindow(pendingJoinUrl);
    pendingJoinUrl = undefined;
  } else if (!launchedAtLogin(process.argv)) {
    openWindow();
  }
  if (agent && agentAccount) await announceAgent(account, agent.service, agentAccount);
}

/** Link this Computer, then print the single READY line (never the token); exits non-zero when linking fails. */
async function announceAgent(account: DesktopAccount, service: URL, signedIn: AgentAccount) {
  const linked = await account.linkAgent();
  if (linked.outcome !== "linked") {
    console.error(`ERROR Could not link this computer to the Account (${linked.outcome}).`);
    app.exit(1);
    return;
  }
  const cdp = await agentCdpEndpoint();
  console.log(agentReadyLine({ service, account: signedIn, cdp }));
}
