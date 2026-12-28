// Playwright fixture driving the packaged native NSH Desktop app over its feature-gated
// Unix-socket automation endpoint (`sigo.automation.v1`, ADR-0087 section 7).
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { join } from "node:path";

import { z } from "zod";

import { cleanUp, waitForProcessesExit } from "./core-fixture.ts";
import { ensureAutomationAppBinary } from "./desktop-native-app-binaries.ts";
import {
  layoutSnapshotSchema,
  type LayoutShellSnapshot,
  sidebarChromeSchema,
  type SidebarChromeSnapshot,
} from "./desktop-native-layout-schemas.ts";
import {
  accountJwtSummarySchema,
  accountSnapshotSchema,
  automationHealthSchema,
  confirmationRecordSchema,
  daemonDiagnosticsSchema,
  daemonHelloSchema,
  daemonSocketInfoSchema,
  daemonStatusSchema,
  glyphCacheStatsSchema,
  guardedPasteOutcomeSchema,
  paneImeSnapshotSchema,
  paneMetricsSchema,
  openAsPaneOutcomeSchema,
  scratchSnapshotSchema,
  settingsWindowSnapshotSchema,
  shellSnapshotSchema,
  traySnapshotSchema,
  updateHandoffSchema,
  updaterSnapshotSchema,
  webSurfaceSnapshotSchema,
  windowLifecycleSnapshotSchema,
  windowPlacementSnapshotSchema,
  windowScreenshotResultSchema,
  windowSizeSnapshotSchema,
  type AccountJwtSummary,
  type AccountSnapshot,
  type AutomationHealth,
  type ConfirmationRecord,
  type GlyphCacheStats,
  type GuardedPasteOutcome,
  type PaneImeSnapshot,
  type PaneMetrics,
  type OpenAsPaneOutcome,
  type ScratchSnapshot,
  type SettingsWindowSnapshot,
  type ShellSnapshot,
  type TraySnapshot,
  type UpdateHandoff,
  type UpdaterSnapshot,
  type WebSurfaceSnapshot,
  type WindowLifecycleSnapshot,
  type WindowPlacementSnapshot,
  type WindowScreenshotResult,
  type WindowSizeSnapshot,
} from "./desktop-native-schemas.ts";
import { endWithWorker } from "./end-with-worker.ts";
import { startDesktopDaemon } from "./host-daemon-fixture.ts";

export * from "./desktop-native-app-binaries.ts";
export * from "./desktop-native-layout-schemas.ts";
export * from "./desktop-native-schemas.ts";

const rpcErrorSchema = z.object({
  code: z.number(),
  message: z.string(),
  data: z.record(z.string(), z.unknown()).optional(),
});

const rpcResponseSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.unknown(),
  result: z.unknown().optional(),
  error: rpcErrorSchema.optional(),
});

export class AutomationRpcError extends Error {
  readonly code: number;
  readonly data: Record<string, unknown> | undefined;

  constructor(code: number, message: string, data?: Record<string, unknown>) {
    super(message);
    this.name = "AutomationRpcError";
    this.code = code;
    this.data = data;
  }
}

export interface NativeDesktopLaunchOptions {
  /** Path to a prebuilt packaged app binary; defaults to the automation-packaged NSH app. */
  readonly executablePath?: string;
  /** Extra environment variables layered over the isolated environment. */
  readonly env?: Record<string, string | undefined>;
  /** Isolated herdr-core socket path (reusing acceptance.md isolated-core flow). */
  readonly coreSocket?: string;
  /** Local test Service origin when online; omitted for offline runs. */
  readonly serviceOrigin?: string;
  /**
   * Starts the compiled Host daemon for the app's state directory, and stops it on `close`. Desktop
   * never runs one itself (ADR-0101).
   */
  readonly daemon?: boolean | string;
  /** Startup timeout waiting for the automation socket to become ready. */
  readonly launchTimeoutMs?: number;
  /**
   * The test checks something only the active app has, such as real keyboard focus. The window then
   * comes to the front and takes the keyboard from whoever uses this Mac.
   */
  readonly needsActiveApp?: boolean;
  /**
   * Opens a new state as a new user finds it, which is on Bots (decision 0227). Without it the state
   * says that the terminals were left in front, where most tests start.
   */
  readonly firstUse?: boolean;
}

/** The app opens where it was left, so that a new state has to say that this was the terminals. */
function leaveOnTerminals(dataDir: string, service = "https://api.sigo.sh"): void {
  const file = join(dataDir, "desktop-place-pages.json");
  if (existsSync(file)) return;
  mkdirSync(dataDir, { recursive: true });
  const left = { service, account: null, last: "terminals", bots: null, workspaces: null };
  writeFileSync(file, JSON.stringify({ version: 2, accounts: [left] }));
}

/** Whether a test app shows its windows: the test needs it, or `SIGO_TEST_SHOW_WINDOWS=1` asks. */
function showsWindows(needsActiveApp = false): boolean {
  return needsActiveApp || process.env.SIGO_TEST_SHOW_WINDOWS === "1";
}

/** Environment that keeps an automation app off the screen, unless its windows show. */
export function headlessEnvironment(needsActiveApp = false): Record<string, string> {
  return showsWindows(needsActiveApp) ? {} : { SIGO_AUTOMATION_HEADLESS: "1" };
}

export class NativeDesktopClient {
  private readonly socketPath: string;
  private readonly token: string;
  private nextId = 1;

  constructor(socketPath: string, token: string) {
    this.socketPath = socketPath;
    this.token = token;
  }

  async call(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const id = this.nextId++;
    const payload = `${JSON.stringify({
      jsonrpc: "2.0",
      id,
      token: this.token,
      method,
      params,
    })}\n`;

    const rawLine = await new Promise<string>((resolveLine, rejectLine) => {
      const socket: Socket = createConnection(this.socketPath);
      let buffer = "";
      let settled = false;

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        fn();
      };

      socket.on("error", (err) => finish(() => rejectLine(err)));
      socket.on("connect", () => {
        socket.write(payload);
      });
      socket.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        const newline = buffer.indexOf("\n");
        if (newline !== -1) {
          const line = buffer.slice(0, newline);
          finish(() => resolveLine(line));
        }
      });
      socket.on("end", () => {
        finish(() => rejectLine(new Error(`Automation socket closed before reply for ${method}`)));
      });
    });

    const parsed = rpcResponseSchema.parse(JSON.parse(rawLine));
    if (parsed.error) {
      throw new AutomationRpcError(parsed.error.code, parsed.error.message, parsed.error.data);
    }
    return parsed.result;
  }

  async health(): Promise<AutomationHealth> {
    return automationHealthSchema.parse(await this.call("automation.health"));
  }

  async snapshot(): Promise<ShellSnapshot> {
    return shellSnapshotSchema.parse(await this.call("workbench.snapshot"));
  }

  async dispatchIntent(intent: Record<string, unknown>): Promise<ShellSnapshot> {
    const result = z
      .object({ ok: z.literal(true), snapshot: shellSnapshotSchema })
      .parse(await this.call("workbench.dispatchIntent", { intent }));
    return result.snapshot;
  }

  async layoutSnapshot(): Promise<LayoutShellSnapshot> {
    return layoutSnapshotSchema.parse(await this.call("layout.snapshot"));
  }

  async layoutDispatchIntent(intent: Record<string, unknown>): Promise<LayoutShellSnapshot> {
    const result = z
      .object({ ok: z.literal(true), snapshot: layoutSnapshotSchema })
      .parse(await this.call("layout.dispatchIntent", { intent }));
    return result.snapshot;
  }

  async sidebarChrome(): Promise<SidebarChromeSnapshot> {
    return sidebarChromeSchema.parse(await this.call("sidebarChrome.snapshot"));
  }

  async toggleSidebar(): Promise<SidebarChromeSnapshot> {
    return sidebarChromeSchema.parse(await this.call("sidebarChrome.toggleSidebar"));
  }

  async layoutClipboard(): Promise<string> {
    const result = z.object({ text: z.string() }).parse(await this.call("layout.clipboard"));
    return result.text;
  }

  async paneGridText(paneId: string) {
    return z
      .object({
        paneId: z.string(),
        cols: z.number(),
        rows: z.number(),
        lines: z.array(z.string()),
        text: z.string(),
      })
      .parse(await this.call("pane.gridText", { paneId }));
  }

  async paneMetrics(paneId: string): Promise<PaneMetrics> {
    return paneMetricsSchema.parse(await this.call("pane.metrics", { paneId }));
  }

  async glyphCacheStats(): Promise<GlyphCacheStats> {
    return glyphCacheStatsSchema.parse(await this.call("glyphCache.stats"));
  }

  async paneIme(
    paneId: string,
    command:
      | { action: "state" }
      | {
          action: "setMarkedText";
          text: string;
          selection_location?: number;
          selection_length?: number;
        }
      | { action: "unmarkText" }
      | { action: "insertText"; text: string }
      | { action: "commitWithStrayCommand"; text: string; unmark_first?: boolean }
      | { action: "cancelPreeditKey" }
      | { action: "firstRect"; location?: number; length?: number },
  ): Promise<PaneImeSnapshot> {
    return paneImeSnapshotSchema.parse(await this.call("pane.ime", { paneId, ...command }));
  }

  async daemonHello() {
    return daemonHelloSchema.parse(await this.call("daemon.hello"));
  }

  async daemonStatus() {
    return daemonStatusSchema.parse(await this.call("daemon.status"));
  }

  async daemonDiagnostics() {
    return daemonDiagnosticsSchema.parse(await this.call("daemon.diagnostics"));
  }

  async daemonSocketInfo() {
    return daemonSocketInfoSchema.parse(await this.call("daemon.socketInfo"));
  }

  async evalWebSurface(script: string, surfaceId?: string) {
    return z
      .object({ value: z.unknown() })
      .parse(await this.call("webview.eval", { script, ...(surfaceId && { surfaceId }) }));
  }

  async keychainSet(key: string, value: string): Promise<void> {
    await this.call("test.keychain.set", { key, value });
  }

  async keychainGet(key: string): Promise<string | null> {
    const res = z
      .object({ key: z.string(), value: z.string().nullable() })
      .parse(await this.call("test.keychain.get", { key }));
    return res.value;
  }

  async keychainDelete(key: string): Promise<boolean> {
    const res = z
      .object({ deleted: z.boolean() })
      .parse(await this.call("test.keychain.delete", { key }));
    return res.deleted;
  }

  async keychainList(): Promise<string[]> {
    const res = z
      .object({ keys: z.array(z.string()) })
      .parse(await this.call("test.keychain.list"));
    return res.keys;
  }

  async externalUrls(): Promise<string[]> {
    const res = z
      .object({ urls: z.array(z.string()) })
      .parse(await this.call("test.externalUrls.list"));
    return res.urls;
  }

  async clearExternalUrls(): Promise<void> {
    await this.call("test.externalUrls.clear");
  }

  async injectWorkbenchDeepLink(url: string): Promise<{
    readonly workbenchHandled: boolean;
    readonly workbenchTarget: Record<string, unknown> | null;
  }> {
    return z
      .object({
        ok: z.literal(true),
        workbenchHandled: z.boolean(),
        workbenchTarget: z.record(z.string(), z.unknown()).nullable(),
      })
      .parse(await this.call("test.deepLink.inject", { url }));
  }

  async accountSnapshot(): Promise<AccountSnapshot> {
    return accountSnapshotSchema.parse(await this.call("account.snapshot"));
  }

  async accountSignIn(): Promise<AccountSnapshot> {
    return accountSnapshotSchema.parse(await this.call("account.signIn"));
  }

  async accountOpenBrowserAgain(): Promise<AccountSnapshot> {
    return accountSnapshotSchema.parse(await this.call("account.openBrowserAgain"));
  }

  async accountCancelSignIn(): Promise<AccountSnapshot> {
    return accountSnapshotSchema.parse(await this.call("account.cancelSignIn"));
  }

  async accountSignOut(reason?: string): Promise<AccountSnapshot> {
    return accountSnapshotSchema.parse(
      await this.call("account.signOut", reason ? { reason } : {}),
    );
  }

  async accountMintJwt(forceRefresh = false): Promise<AccountJwtSummary> {
    return accountJwtSummarySchema.parse(await this.call("account.mintJwt", { forceRefresh }));
  }

  async accountSensitiveAction(action: Record<string, unknown>): Promise<Record<string, unknown>> {
    return z
      .record(z.string(), z.unknown())
      .parse(await this.call("account.sensitiveAction", { action }));
  }

  async accountBridgeFrame(frameBase64: string): Promise<string> {
    const res = z
      .object({ frameBase64: z.string() })
      .parse(await this.call("account.bridgeFrame", { frameBase64 }));
    return res.frameBase64;
  }

  async accountSignOutEvents() {
    const res = z
      .object({
        events: z.array(
          z.object({
            serviceOrigin: z.string(),
            accountId: z.string().nullable(),
            reason: z.string(),
          }),
        ),
      })
      .parse(await this.call("account.signOutEvents"));
    return res.events;
  }

  async accountRefreshLinkedNotice(): Promise<AccountSnapshot> {
    return accountSnapshotSchema.parse(await this.call("account.refreshLinkedNotice"));
  }

  async accountSwitchServiceOrigin(address: string): Promise<AccountSnapshot> {
    return accountSnapshotSchema.parse(await this.call("account.switchServiceOrigin", { address }));
  }

  async accountUseOfficialServer(): Promise<AccountSnapshot> {
    return accountSnapshotSchema.parse(await this.call("account.useOfficialServer"));
  }

  async scratchSnapshot(): Promise<ScratchSnapshot> {
    return scratchSnapshotSchema.parse(await this.call("scratch.snapshot"));
  }

  async scratchToggle(): Promise<ScratchSnapshot> {
    return scratchSnapshotSchema.parse(await this.call("scratch.toggle"));
  }

  async scratchToggleNow(): Promise<ScratchSnapshot> {
    return scratchSnapshotSchema.parse(await this.call("scratch.toggleNow"));
  }

  async scratchOpen(): Promise<ScratchSnapshot> {
    return scratchSnapshotSchema.parse(await this.call("scratch.open"));
  }

  async scratchOpenNow(): Promise<ScratchSnapshot> {
    return scratchSnapshotSchema.parse(await this.call("scratch.openNow"));
  }

  async scratchClose(): Promise<ScratchSnapshot> {
    return scratchSnapshotSchema.parse(await this.call("scratch.close"));
  }

  async scratchRetry(): Promise<ScratchSnapshot> {
    return scratchSnapshotSchema.parse(await this.call("scratch.retry"));
  }

  async scratchOpenForSpace(spaceId: string): Promise<ScratchSnapshot> {
    return scratchSnapshotSchema.parse(await this.call("scratch.openForSpace", { spaceId }));
  }

  async scratchCancelSpacePicker(): Promise<ScratchSnapshot> {
    return scratchSnapshotSchema.parse(await this.call("scratch.cancelSpacePicker"));
  }

  async scratchDismissError(): Promise<ScratchSnapshot> {
    return scratchSnapshotSchema.parse(await this.call("scratch.dismissError"));
  }

  async scratchOpenAsPane(): Promise<OpenAsPaneOutcome> {
    return openAsPaneOutcomeSchema.parse(await this.call("scratch.openAsPane"));
  }

  async scratchSetZoomed(zoomed: boolean): Promise<ScratchSnapshot> {
    return scratchSnapshotSchema.parse(await this.call("scratch.setZoomed", { zoomed }));
  }

  async scratchSetStageGeometry(width: number, height: number): Promise<ScratchSnapshot> {
    return scratchSnapshotSchema.parse(
      await this.call("scratch.setStageGeometry", { width, height }),
    );
  }

  async scratchSetSheetHeight(height: number): Promise<ScratchSnapshot> {
    return scratchSnapshotSchema.parse(await this.call("scratch.setSheetHeight", { height }));
  }

  async scratchSetSheetSize(width: number, height: number): Promise<ScratchSnapshot> {
    return scratchSnapshotSchema.parse(await this.call("scratch.setSheetSize", { width, height }));
  }

  async scratchSetFocus(target: string): Promise<ScratchSnapshot> {
    return scratchSnapshotSchema.parse(await this.call("scratch.setFocus", { target }));
  }

  async scratchSetSearchOpen(open: boolean): Promise<ScratchSnapshot> {
    return scratchSnapshotSchema.parse(await this.call("scratch.setSearchOpen", { open }));
  }

  async scratchSendInput(text: string): Promise<void> {
    await this.call("scratch.sendInput", { text });
  }

  async scratchPaste(): Promise<GuardedPasteOutcome> {
    return guardedPasteOutcomeSchema.parse(await this.call("scratch.paste"));
  }

  async scratchSetHoldPaste(hold: boolean): Promise<{ hold: boolean; pending: boolean }> {
    return z
      .object({ hold: z.boolean(), pending: z.boolean() })
      .parse(await this.call("scratch.setHoldPaste", { hold }));
  }

  async scratchFinishHeldPaste(text: string): Promise<GuardedPasteOutcome> {
    return guardedPasteOutcomeSchema.parse(await this.call("scratch.finishHeldPaste", { text }));
  }

  async windowPlacement(): Promise<WindowPlacementSnapshot> {
    return windowPlacementSnapshotSchema.parse(await this.call("window.placement"));
  }

  async settingsWindowSnapshot(): Promise<SettingsWindowSnapshot> {
    return settingsWindowSnapshotSchema.parse(await this.call("window.settingsSnapshot"));
  }

  async windowClose(): Promise<WindowPlacementSnapshot> {
    return windowPlacementSnapshotSchema.parse(await this.call("window.close"));
  }

  async windowActivate(): Promise<WindowPlacementSnapshot> {
    return windowPlacementSnapshotSchema.parse(await this.call("window.activate"));
  }

  async windowLifecycle(): Promise<WindowLifecycleSnapshot> {
    return windowLifecycleSnapshotSchema.parse(await this.call("window.lifecycle"));
  }

  /** Replaces the real focus state of the main window from now on. */
  async windowSetForeground(foreground: boolean): Promise<void> {
    await this.call("window.setForeground", { foreground });
  }

  async windowMinimize(): Promise<WindowPlacementSnapshot> {
    return windowPlacementSnapshotSchema.parse(await this.call("window.minimize"));
  }

  async windowRestore(): Promise<WindowPlacementSnapshot> {
    return windowPlacementSnapshotSchema.parse(await this.call("window.restore"));
  }

  async windowSetSize(options?: {
    width?: number;
    height?: number;
    scale?: number;
  }): Promise<WindowSizeSnapshot> {
    return windowSizeSnapshotSchema.parse(
      await this.call("window.setSize", {
        ...(options?.width !== undefined && { width: options.width }),
        ...(options?.height !== undefined && { height: options.height }),
        ...(options?.scale !== undefined && { scale: options.scale }),
      }),
    );
  }

  async windowScreenshot(options?: {
    path?: string;
    region?: { x: number; y: number; width: number; height: number };
    scale?: number;
  }): Promise<WindowScreenshotResult> {
    return windowScreenshotResultSchema.parse(
      await this.call("window.screenshot", {
        ...(options?.path !== undefined && { path: options.path }),
        ...(options?.region !== undefined && { region: options.region }),
        ...(options?.scale !== undefined && { scale: options.scale }),
      }),
    );
  }

  async confirmDialogs(): Promise<ConfirmationRecord[]> {
    const res = z
      .object({ dialogs: z.array(confirmationRecordSchema) })
      .parse(await this.call("test.confirmDialog.list"));
    return res.dialogs;
  }

  async setConfirmDialogAnswer(answer: "confirm" | "cancel" | null): Promise<void> {
    await this.call("test.confirmDialog.setAnswer", { answer });
  }

  async answerConfirmDialog(
    answer: "confirm" | "cancel",
    id?: number,
  ): Promise<ConfirmationRecord> {
    const res = z.object({ dialog: confirmationRecordSchema }).parse(
      await this.call("test.confirmDialog.answer", {
        answer,
        ...(id !== undefined && { id }),
      }),
    );
    return res.dialog;
  }

  async loginItem(): Promise<boolean> {
    const res = z.object({ openAtLogin: z.boolean() }).parse(await this.call("test.loginItem.get"));
    return res.openAtLogin;
  }

  async setLoginItem(openAtLogin: boolean): Promise<boolean> {
    const res = z
      .object({ openAtLogin: z.boolean() })
      .parse(await this.call("test.loginItem.set", { openAtLogin }));
    return res.openAtLogin;
  }

  async traySnapshot(): Promise<TraySnapshot> {
    return traySnapshotSchema.parse(await this.call("test.tray.snapshot"));
  }

  async clickTray(id: string): Promise<ShellSnapshot> {
    const res = z
      .object({ ok: z.literal(true), snapshot: shellSnapshotSchema })
      .parse(await this.call("test.tray.click", { id }));
    return res.snapshot;
  }

  async setReducedMotion(enabled: boolean): Promise<boolean> {
    const res = z
      .object({ reducedMotion: z.boolean() })
      .parse(await this.call("test.motion.setReduced", { enabled }));
    return res.reducedMotion;
  }

  async updaterSnapshot(): Promise<UpdaterSnapshot> {
    return updaterSnapshotSchema.parse(await this.call("updater.snapshot"));
  }

  async updaterCheck(manual = true): Promise<UpdaterSnapshot> {
    return updaterSnapshotSchema.parse(await this.call("updater.check", { manual }));
  }

  /** Downloads the newest version, or opens its page when it has no archive. */
  async updaterUpdate(): Promise<UpdaterSnapshot> {
    return updaterSnapshotSchema.parse(await this.call("updater.update"));
  }

  async updaterInstall(silent = false): Promise<UpdaterSnapshot> {
    return updaterSnapshotSchema.parse(await this.call("updater.install", { silent }));
  }

  async updaterMarkAnnounced(): Promise<UpdaterSnapshot> {
    return updaterSnapshotSchema.parse(await this.call("updater.markAnnounced"));
  }

  async updaterSetAutoCheck(enabled: boolean): Promise<UpdaterSnapshot> {
    return updaterSnapshotSchema.parse(await this.call("updater.setAutoCheck", { enabled }));
  }

  async updaterOpenReleaseNotes(): Promise<UpdaterSnapshot> {
    return updaterSnapshotSchema.parse(await this.call("updater.openReleaseNotes"));
  }

  async updaterOpenDownloadPage(): Promise<UpdaterSnapshot> {
    return updaterSnapshotSchema.parse(await this.call("updater.openDownloadPage"));
  }

  async updaterRecordWindowContext(context: {
    route: string;
    activeTab: string;
    windowBounds?: { x: number; y: number; width: number; height: number };
  }): Promise<void> {
    await this.call("updater.recordWindowContext", context);
  }

  async updaterRestoredHandoff(): Promise<UpdateHandoff | null> {
    const res = z
      .object({ handoff: updateHandoffSchema.nullable() })
      .parse(await this.call("updater.restoredHandoff"));
    return res.handoff;
  }

  async updaterSetInstallBehavior(mode: "succeedAndQuit" | "fail"): Promise<void> {
    await this.call("updater.setInstallBehavior", { mode });
  }

  /** Process id of this app's own WebKit content process; null while there is none. */
  async webviewProcessId(): Promise<number | null> {
    const result = z
      .object({ pid: z.number().int().positive().nullable() })
      .parse(await this.call("webview.processId"));
    return result.pid;
  }

  /** `WKWebView.pageZoom` of the live view; null while there is none. */
  async webviewPageZoom(): Promise<number | null> {
    const result = z
      .object({ pageZoom: z.number().nullable() })
      .parse(await this.call("webview.pageZoom"));
    return result.pageZoom;
  }

  /** Whether an application menu item is enabled; `choose` also runs it. Null when it is absent. */
  async applicationMenuItem(path: readonly string[], choose = false): Promise<boolean | null> {
    const result = z
      .object({ enabled: z.boolean().nullable() })
      .parse(await this.call("test.applicationMenu.item", { path, choose }));
    return result.enabled;
  }

  /** Every native alert Sigo showed, oldest first. */
  async alerts() {
    return z
      .object({ alerts: z.array(z.object({ title: z.string(), description: z.string() })) })
      .parse(await this.call("test.alert.list")).alerts;
  }

  async webviewState(): Promise<WebSurfaceSnapshot> {
    return webSurfaceSnapshotSchema.parse(await this.call("webview.state"));
  }

  async webviewEval(script: string): Promise<unknown> {
    const res = z.object({ value: z.unknown() }).parse(await this.call("webview.eval", { script }));
    return res.value;
  }

  async webviewOpenTab(params: {
    readonly tabId?: string;
    readonly route: string;
    readonly title?: string;
  }): Promise<WebSurfaceSnapshot> {
    return webSurfaceSnapshotSchema.parse(await this.call("webview.openTab", params));
  }

  async webviewSelectTab(tabId: string): Promise<WebSurfaceSnapshot> {
    return webSurfaceSnapshotSchema.parse(await this.call("webview.selectTab", { tabId }));
  }

  async webviewCloseTab(tabId: string): Promise<WebSurfaceSnapshot> {
    return webSurfaceSnapshotSchema.parse(await this.call("webview.closeTab", { tabId }));
  }

  async webviewHide(): Promise<WebSurfaceSnapshot> {
    return webSurfaceSnapshotSchema.parse(await this.call("webview.hide"));
  }

  async webviewOpenExplainerPeek(params: {
    readonly route: string;
    readonly title?: string;
  }): Promise<WebSurfaceSnapshot> {
    return webSurfaceSnapshotSchema.parse(await this.call("webview.openExplainerPeek", params));
  }

  async webviewPinExplainerPeek(): Promise<WebSurfaceSnapshot> {
    return webSurfaceSnapshotSchema.parse(await this.call("webview.pinExplainerPeek"));
  }

  async webviewCloseExplainerPeek(): Promise<WebSurfaceSnapshot> {
    return webSurfaceSnapshotSchema.parse(await this.call("webview.closeExplainerPeek"));
  }

  async webviewFocus(params: {
    readonly target: "webview" | "pane";
    readonly paneId?: string;
    readonly restoreCaret?: boolean;
  }): Promise<{ readonly focused: boolean; readonly snapshot: WebSurfaceSnapshot }> {
    return z
      .object({ focused: z.boolean(), snapshot: webSurfaceSnapshotSchema })
      .parse(await this.call("webview.focus", params));
  }

  async webviewSetAppearance(params: {
    readonly theme?: "system" | "dark" | "light";
    readonly density?: "comfortable" | "compact";
    readonly reducedMotion?: boolean;
  }): Promise<WebSurfaceSnapshot> {
    return webSurfaceSnapshotSchema.parse(await this.call("webview.setAppearance", params));
  }

  async requestQuit(): Promise<void> {
    await this.call("app.quit");
  }
}

export interface NativeDesktopSession {
  readonly pid: number;
  readonly socketPath: string;
  readonly keychainFile: string;
  /**
   * System idle time in seconds, as the app sees it. Absent at launch, which reads as active, so
   * the state of the Mac running the test never counts.
   */
  readonly idleSecondsFile: string;
  readonly client: NativeDesktopClient;
  readonly logs: () => string;
  /** Starts another Host daemon for this app, as launchd does after the first one died. */
  startDaemon(): Promise<void>;
  close(): Promise<void>;
}

async function waitForHealth(
  client: NativeDesktopClient,
  child: ChildProcess,
  timeoutMs: number,
  logs: () => string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `Native desktop exited before automation became ready (code=${String(child.exitCode)}, signal=${String(child.signalCode)}):\n${logs()}`,
      );
    }
    try {
      await client.health();
      return;
    } catch {
      // Socket not yet bound or app still booting; retry briefly.
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error(
    `Timed out waiting for native desktop automation socket after ${timeoutMs}ms:\n${logs()}`,
  );
}

/** The socket answers a little before the first window exists. Some launches never open one. */
async function waitForMainWindow(client: NativeDesktopClient): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline && !(await client.windowPlacement()).visible) {
    await new Promise((r) => setTimeout(r, 25));
  }
}

/**
 * Launches the packaged NSH Desktop app with isolated HOME/XDG/state/keychain directories and
 * connects a typed automation RPC client over its test-only Unix socket.
 */
export async function launchNativeDesktop(
  root: string,
  options: NativeDesktopLaunchOptions = {},
): Promise<NativeDesktopSession> {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const executablePath = options.executablePath ?? ensureAutomationAppBinary();
  const socketPath = join(root, "automation.sock");
  const keychainFile = join(root, "test-keychain.json");
  const idleSecondsFile = join(root, "idle-seconds");
  const token = randomBytes(16).toString("hex");

  const isolatedEnv = Object.fromEntries(
    Object.entries({
      HOME: root,
      PATH: process.env.PATH ?? "",
      XDG_RUNTIME_DIR: root,
      XDG_CONFIG_HOME: root,
      XDG_STATE_HOME: root,
      XDG_DATA_HOME: root,
      XDG_CACHE_HOME: root,
      SIGO_STATE_DIR: join(root, "state"),
      SIGO_TEST_DATA_DIR: join(root, "data"),
      SIGO_AUTOMATION_SOCKET: socketPath,
      SIGO_AUTOMATION_TOKEN: token,
      SIGO_TEST_KEYCHAIN_FILE: keychainFile,
      SIGO_TEST_REDUCED_MOTION: "1",
      SIGO_TEST_IDLE_SECONDS_FILE: idleSecondsFile,
      ...headlessEnvironment(options.needsActiveApp),
      ...(options.coreSocket && { HC_SOCKET: options.coreSocket }),
      ...(options.serviceOrigin
        ? { SIGO_SERVICE_ORIGIN: options.serviceOrigin }
        : { SIGO_RELAY_ORIGIN: "https://127.0.0.1:1" }),
      ...options.env,
    }).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );

  if (!options.firstUse) {
    leaveOnTerminals(isolatedEnv.SIGO_TEST_DATA_DIR!, isolatedEnv.SIGO_SERVICE_ORIGIN);
  }

  let daemon = options.daemon
    ? await startDesktopDaemon(
        isolatedEnv,
        typeof options.daemon === "string" ? options.daemon : undefined,
      )
    : undefined;

  let output = "";
  // After one crash macOS asks "reopen windows?" before the first window of every later launch, which
  // blocks the main thread; tests never restore windows.
  const child = spawn(executablePath, ["-ApplePersistenceIgnoreState", "YES"], {
    cwd: root,
    env: isolatedEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  endWithWorker(child);
  child.stdout?.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8");
  });

  const pid = child.pid;
  if (pid === undefined) {
    throw new Error(`Failed to spawn native desktop executable: ${executablePath}`);
  }

  const client = new NativeDesktopClient(socketPath, token);
  try {
    await waitForHealth(client, child, options.launchTimeoutMs ?? 20_000, () => output);
    await waitForMainWindow(client);
  } catch (error) {
    child.kill("SIGKILL");
    await cleanUp(
      () => waitForProcessesExit([pid], "native desktop startup failure"),
      () => daemon?.stop(),
    );
    throw error;
  }

  // A shown window behind another one is occluded and gets no CAMetalLayer drawables, so bring it to
  // the front. A headless one always draws.
  if (process.platform === "darwin" && showsWindows(options.needsActiveApp)) {
    try {
      execFileSync(
        "osascript",
        [
          "-e",
          `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`,
        ],
        { stdio: "ignore", timeout: 2_000 },
      );
    } catch {
      // Best-effort only: headless or permission-restricted environments continue cleanly.
    }
  }

  const quit = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        await client.requestQuit();
      } catch {
        // App may already be shutting down; fall through to process wait/kill.
      }
      const exitedGracefully =
        child.exitCode !== null ||
        child.signalCode !== null ||
        (await once(child, "exit", { signal: AbortSignal.timeout(2_500) }).then(
          () => true,
          () => false,
        ));
      if (!exitedGracefully) {
        child.kill("SIGTERM");
        try {
          await waitForProcessesExit([pid], "native desktop SIGTERM");
        } catch {
          child.kill("SIGKILL");
          await waitForProcessesExit([pid], "native desktop SIGKILL");
        }
      }
    }
  };

  let closed = false;
  return {
    pid,
    socketPath,
    keychainFile,
    idleSecondsFile,
    client,
    logs: () => output,
    async startDaemon() {
      await daemon?.stop();
      daemon = await startDesktopDaemon(isolatedEnv);
    },
    async close() {
      if (closed) return;
      closed = true;
      // The daemon ends also when the app does not.
      await cleanUp(quit, () => daemon?.stop());
    },
  };
}
