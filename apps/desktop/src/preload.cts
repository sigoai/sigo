// Electron sandbox preloads only support CommonJS imports; `import x = require()` is not erasable, so use typed require.
const electron: typeof import("electron") = require("electron");

// Host API (ADR-0014): exposes only native shell capabilities and the desktop Account session kept
// in the main process. Environment capabilities (local Environment id, Terminals, devices, core
// selection, etc.) are served by Host daemon via same-origin `/api`, never here. Values passed by the
// main process via additionalArguments are still validated as untrusted input in the renderer.
function readArgument(prefix: string) {
  return process.argv.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
}

// Terminal data channel (ADR-0028, SIGO-289): contextBridge cannot transfer MessagePorts, so the
// channel returned by the main process (port or loopback URL, unvalidated) is posted into the page
// via window.postMessage (same window, per Electron's isolated-context pattern), and the page hands
// it to the data channel worker, claiming messages tagged with `sigo`. Preload's type environment
// has no DOM, so declare only the window.postMessage signature used here.
const page = globalThis as typeof globalThis & {
  postMessage(message: unknown, targetOrigin: string, transfer: readonly unknown[]): void;
};
electron.ipcRenderer.on(
  "secure-channel-link",
  (event, data: { request: unknown; link: unknown }) => {
    page.postMessage({ sigo: "secure-channel-link", request: data.request, link: data.link }, "*", [
      ...event.ports,
    ]);
  },
);
electron.ipcRenderer.on("terminal-records-link", (event, link: unknown) => {
  page.postMessage({ sigo: "terminal-records-link", link }, "*", [...event.ports]);
});
electron.ipcRenderer.on("files-channel-link", (event, link: unknown) => {
  page.postMessage({ sigo: "files-channel-link", link }, "*", [...event.ports]);
});
electron.ipcRenderer.on("conversations-channel-link", (event, link: unknown) => {
  page.postMessage({ sigo: "conversations-channel-link", link }, "*", [...event.ports]);
});

const serviceOrigin: unknown = electron.ipcRenderer.sendSync("account-service-origin");

electron.contextBridge.exposeInMainWorld("desktopWorkbench", {
  // Active Account service origin (null when unset) and this computer's name: used by the renderer when opening other Environments under the Account via Relay (SIGO-167).
  service: typeof serviceOrigin === "string" ? serviceOrigin : null,
  deviceName: readArgument("--sigo-device-name=") ?? null,
  // No system title bar on macOS (hiddenInset traffic lights, left) or Windows (page-drawn window controls, right): the workbench reserves that corner and the drag region.
  titleBar:
    process.platform === "darwin" ? "inset" : process.platform === "win32" ? "custom" : "native",
  windowControls: {
    ...(process.platform === "darwin" && {
      fullScreen: {
        state: (): Promise<unknown> => electron.ipcRenderer.invoke("workbench-window-full-screen"),
        onChange: (listener: (fullScreen: unknown) => void): (() => void) => {
          const notify = (_event: unknown, fullScreen: unknown) => listener(fullScreen);
          electron.ipcRenderer.on("window-full-screen", notify);
          return () => electron.ipcRenderer.off("window-full-screen", notify);
        },
      },
    }),
    run: (action: string) => electron.ipcRenderer.send("workbench-window-control", action),
    maximized: (): Promise<unknown> => electron.ipcRenderer.invoke("workbench-window-maximized"),
    onMaximizedChange: (listener: (maximized: unknown) => void): (() => void) => {
      const notify = (_event: unknown, maximized: unknown) => listener(maximized);
      electron.ipcRenderer.on("window-maximized", notify);
      return () => electron.ipcRenderer.off("window-maximized", notify);
    },
  },
  // App shortcuts are handled by the page; the native menu syncs enabled state and dispatches actions through the Host bridge.
  shortcuts: {
    sync: (snapshot: unknown): Promise<void> =>
      electron.ipcRenderer.invoke("workbench-shortcut-snapshot", snapshot),
    result: (result: unknown): Promise<void> =>
      electron.ipcRenderer.invoke("workbench-shortcut-result", result),
    zoom: (action: unknown): Promise<void> =>
      electron.ipcRenderer.invoke("workbench-page-zoom", action),
    onCommand: (listener: (command: unknown) => void): (() => void) => {
      const notify = (_event: unknown, command: unknown) => listener(command);
      electron.ipcRenderer.on("workbench-shortcut-command", notify);
      return () => electron.ipcRenderer.off("workbench-shortcut-command", notify);
    },
  },
  clipboard: {
    read: (mode?: boolean | "upload"): Promise<unknown> =>
      electron.ipcRenderer.invoke("workbench-clipboard-read", mode),
    readFile: (selection: string, item: string): Promise<unknown> =>
      electron.ipcRenderer.invoke("workbench-clipboard-read-file", selection, item),
    readText: (): Promise<unknown> => electron.ipcRenderer.invoke("workbench-clipboard-read-text"),
    writeText: (text: string): Promise<void> =>
      electron.ipcRenderer.invoke("workbench-clipboard-write-text", text),
  },
  secureChannel: {
    connect: (request: string): void =>
      electron.ipcRenderer.send("secure-channel-connect", request),
  },
  // Local Host daemon Unix socket RPC bridge (ADR-0072).
  daemon: {
    protocol: "proto",
    hello: (): Promise<unknown> => electron.ipcRenderer.invoke("desktop-daemon-hello"),
    status: (): Promise<unknown> => electron.ipcRenderer.invoke("desktop-daemon-status"),
    diagnostics: (): Promise<unknown> => electron.ipcRenderer.invoke("desktop-daemon-diagnostics"),
  },
  // Terminal data channel: request one from the main process; the reply arrives on window as `{sigo: "terminal-records-link"}` (see above).
  terminalRecords: {
    connect: (): void => electron.ipcRenderer.send("terminal-records-connect"),
  },
  // Files channel: request one from the main process; the reply arrives on window as `{sigo: "files-channel-link"}` (see above).
  filesChannel: {
    connect: (): void => electron.ipcRenderer.send("files-channel-connect"),
  },
  // Chat channel: request one from the main process; the reply arrives on window as `{sigo: "conversations-channel-link"}` (see above).
  conversationsChannel: {
    connect: (): void => electron.ipcRenderer.send("conversations-channel-connect"),
  },
  // Read native paths from dropped Files in the isolated preload; synthetic Files have no path.
  getPathForFile: (file: Parameters<Electron.WebUtils["getPathForFile"]>[0]): string =>
    electron.webUtils.getPathForFile(file),
  // Local-only OS file actions for this computer (ADR-0038, Decision 0081, SIGO-431).
  files: {
    stageScreenshot: (
      file: Parameters<Electron.WebUtils["getPathForFile"]>[0],
      target: unknown,
      request: string,
    ): Promise<unknown> | undefined => {
      if (process.platform !== "darwin") return;
      const path = electron.webUtils.getPathForFile(file);
      if (/\/TemporaryItems\/NSIRD_[^/]+\/[^/]+$/u.test(path))
        return electron.ipcRenderer.invoke("workbench-stage-screenshot", target, path, request);
    },
    cancelScreenshot: (request: string): void =>
      electron.ipcRenderer.send("workbench-cancel-screenshot", request),
    openPath: (path: string): Promise<unknown> =>
      electron.ipcRenderer.invoke("desktop-file-open", path),
    revealInFolder: (path: string): Promise<unknown> =>
      electron.ipcRenderer.invoke("desktop-file-reveal", path),
    openFolder: (path: string): Promise<unknown> =>
      electron.ipcRenderer.invoke("desktop-folder-open", path),
  },
  // Account: the renderer receives display state only; session tokens stay in the main process.
  account: (): Promise<unknown> => electron.ipcRenderer.invoke("account-state"),
  signIn: (provider?: string): Promise<void> =>
    electron.ipcRenderer.invoke("account-sign-in", provider),
  openBrowserAgain: (): Promise<void> => electron.ipcRenderer.invoke("account-open-browser-again"),
  cancelSignIn: (): Promise<void> => electron.ipcRenderer.invoke("account-cancel-sign-in"),
  signOut: (): Promise<void> => electron.ipcRenderer.invoke("account-sign-out"),
  setService: (address: string | null): Promise<unknown> =>
    electron.ipcRenderer.invoke("account-set-service", address),
  environments: (): Promise<unknown> => electron.ipcRenderer.invoke("account-environments"),
  removeEnvironment: (input: { environmentId: string; generation: string }): Promise<unknown> =>
    electron.ipcRenderer.invoke("account-remove-environment", input),
  // Open other Environments under the Account via Relay: the main process only shares the Relay origin from Service discovery, the Account JWT for Relay admission, and a one-time grant signed for this device's public key.
  relay: {
    origin: (): Promise<unknown> => electron.ipcRenderer.invoke("relay-origin"),
    credential: (): Promise<unknown> => electron.ipcRenderer.invoke("relay-credential"),
    grant: (environmentId: string, key: unknown): Promise<unknown> =>
      electron.ipcRenderer.invoke("relay-grant", environmentId, key),
  },
  // Cloud Environment, zero-wake snapshot, and webhook repoint proxy: Account bearer stays in main process.
  cloud: {
    request: (input: { method: string; path: string; body?: string }): Promise<unknown> =>
      electron.ipcRenderer.invoke("cloud-request", input),
  },
  // One-time login handoff credential for "Add phone": the Account session stays in the main process; the renderer only gets the credential embedded in the QR code.
  addDeviceLogin: {
    issue: (): Promise<unknown> => electron.ipcRenderer.invoke("account-issue-add-device-login"),
    cancel: (token: string): Promise<void> =>
      electron.ipcRenderer.invoke("account-cancel-add-device-login", token),
  },
  // Host daemon lifecycle (host-managed): pushes `serving` when availability changes; detailed state is fetched via local `/api/companion`.
  onHostDaemonChange: (listener: (serving: unknown) => void): (() => void) => {
    const notify = (_event: unknown, serving: unknown) => listener(serving);
    electron.ipcRenderer.on("host-daemon-changed", notify);
    return () => electron.ipcRenderer.off("host-daemon-changed", notify);
  },
  computerService: {
    state: (): Promise<unknown> => electron.ipcRenderer.invoke("computer-service-state"),
    change: (action: string): Promise<unknown> =>
      electron.ipcRenderer.invoke("computer-service-action", action),
  },
  // Sanitized diagnostic logs for Host daemon and terminal Host child processes (merged with `/api/core/log` in the connection log dialog).
  processLog: (): Promise<unknown> => electron.ipcRenderer.invoke("desktop-process-log"),
  // Launch-at-login toggle: main process reads and writes OS login items.
  loginItem: {
    state: (): Promise<unknown> => electron.ipcRenderer.invoke("login-item-state"),
    set: (openAtLogin: boolean): Promise<unknown> =>
      electron.ipcRenderer.invoke("login-item-set", openAtLogin),
  },
  onLoginItemChange: (listener: () => void): (() => void) => {
    const notify = () => listener();
    electron.ipcRenderer.on("login-item-changed", notify);
    return () => electron.ipcRenderer.off("login-item-changed", notify);
  },
  // In-app Desktop updates (ADR-0051): all network requests and preference persistence stay in main.
  updates: {
    state: (): Promise<unknown> => electron.ipcRenderer.invoke("desktop-updates-state"),
    check: (): Promise<unknown> => electron.ipcRenderer.invoke("desktop-updates-check"),
    download: (): Promise<unknown> => electron.ipcRenderer.invoke("desktop-updates-download"),
    install: (): Promise<void> => electron.ipcRenderer.invoke("desktop-updates-install"),
    setAutoDownload: (enabled: boolean): Promise<unknown> =>
      electron.ipcRenderer.invoke("desktop-updates-set-auto-download", enabled),
    dismissVersion: (version: string): Promise<unknown> =>
      electron.ipcRenderer.invoke("desktop-updates-dismiss-version", version),
    openReleaseNotes: (): Promise<void> =>
      electron.ipcRenderer.invoke("desktop-updates-open-release-notes"),
    openDownloadPage: (): Promise<void> =>
      electron.ipcRenderer.invoke("desktop-updates-open-download-page"),
    resumeTab: (): unknown => electron.ipcRenderer.sendSync("desktop-updates-resume-tab"),
    resumeFrame: (): Promise<unknown> =>
      electron.ipcRenderer.invoke("desktop-updates-resume-frame"),
    frameShown: (): Promise<void> => electron.ipcRenderer.invoke("desktop-updates-frame-shown"),
    takeCompletion: (): Promise<unknown> =>
      electron.ipcRenderer.invoke("desktop-updates-take-completion"),
    openInstalledReleaseNotes: (): Promise<void> =>
      electron.ipcRenderer.invoke("desktop-updates-open-installed-release-notes"),
    onChange: (listener: (snapshot: unknown) => void): (() => void) => {
      const notify = (_event: unknown, snapshot: unknown) => listener(snapshot);
      electron.ipcRenderer.on("desktop-updates-changed", notify);
      return () => electron.ipcRenderer.off("desktop-updates-changed", notify);
    },
  },
  // Authenticated Live Preview: opens a separate isolated BrowserWindow redeeming a one-time Host daemon grant (Decision 0050).
  livePreview: {
    open: (input: { title: string; grantToken: string; redeemUrl?: string }): Promise<void> =>
      electron.ipcRenderer.invoke("desktop-open-live-preview", input),
  },
  onAccountChange: (listener: (endedOrigin?: string) => void): (() => void) => {
    const notify = (_event: Electron.IpcRendererEvent, endedOrigin?: unknown) =>
      listener(typeof endedOrigin === "string" ? endedOrigin : undefined);
    electron.ipcRenderer.on("account-changed", notify);
    return () => electron.ipcRenderer.off("account-changed", notify);
  },
});
