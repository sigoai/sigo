import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { BrowserWindow, screen, shell } from "electron";

import { createTerminalClipboard } from "./clipboard-files.ts";
import { externalLinkTarget } from "./external-links.ts";
import { deviceName, isWorkbench } from "./main-agent.ts";
import { managedStartupGraceMs, workbenchUrl } from "./main-constants.ts";
import type { DesktopServices, DesktopWindow } from "./main-services.ts";
import type { UpdateUiState } from "./main-types.ts";
import { createDesktopShortcutMenu } from "./shortcuts.ts";
import type { DesktopUpdateHandoff } from "./update-handoff.ts";
import { fitRestoredWindow } from "./update-window.ts";

export interface DesktopWindowDeps {
  services: DesktopServices;
  updateHandoff: DesktopUpdateHandoff;
  shortcutMenu: ReturnType<typeof createDesktopShortcutMenu>;
  updateUi: UpdateUiState;
}

export interface DesktopWindowController {
  getWindow(): DesktopWindow | undefined;
  openWindow(initialUrl?: string): void;
  showWindow(): void;
  openJoinWindow(url: string): void;
}

export function createDesktopWindowController(deps: DesktopWindowDeps): DesktopWindowController {
  const { services, updateUi } = deps;
  let window: DesktopWindow | undefined;

  function openWindow(initialUrl = workbenchUrl) {
    const pending = deps.updateHandoff.takeWindow();
    const openedOffline = services.managedHost?.intentionallyOffline ?? false;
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
      // Windows: no system frame or menu bar; the page draws minimize / maximize / close on the same 44px line.
      ...(process.platform === "win32" && { titleBarStyle: "hidden" as const }),
      webPreferences: {
        session: services.desktopSession,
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
    services.quitGuard.watch(view);
    // Page-drawn Windows controls swap the maximize and restore glyphs.
    view.on("maximize", () => view.webContents.send("window-maximized", true));
    view.on("unmaximize", () => view.webContents.send("window-maximized", false));
    if (process.platform === "darwin") {
      view.on("enter-full-screen", () => view.webContents.send("window-full-screen", true));
      view.on("leave-full-screen", () => view.webContents.send("window-full-screen", false));
    }
    const lifetime = new AbortController();
    // One Local owner session per window: independent takeover scope; its observation streams close with `lifetime` on window close.
    window = {
      view,
      lifetime,
      hostDaemon: services.hostDaemonClient.session(),
      terminalClipboard: createTerminalClipboard(),
      screenshotRequests: new Map(),
    };
    const current = window;
    updateUi.resumeTab = restored?.tab;
    let revealTimer: ReturnType<typeof setTimeout> | undefined;
    const restoreWindowMode = () => {
      if (restored?.maximized) view.maximize();
      if (restored?.fullScreen) view.setFullScreen(true);
    };
    if (restored?.frame) {
      const show = () => {
        if (view.isDestroyed() || !updateUi.resumeFrame) return;
        updateUi.resumeFrame = undefined;
        clearTimeout(revealTimer);
        view.show();
        restoreWindowMode();
        view.webContents.setBackgroundThrottling(true);
      };
      updateUi.resumeFrame = {
        png: Uint8Array.from(Buffer.from(restored.frame, "base64")),
        tab: restored.tab,
        show,
      };
      revealTimer = setTimeout(show, 8_000);
    } else restoreWindowMode();
    view.on("blur", current.terminalClipboard.invalidate);
    view.webContents.on("did-start-navigation", (details) => {
      if (details.isMainFrame && !details.isSameDocument) current.terminalClipboard.invalidate();
    });
    view.webContents.on("render-process-gone", current.terminalClipboard.invalidate);
    view.once("closed", current.terminalClipboard.invalidate);
    // Never open new windows; web and mailto links clicked in a Terminal are handed to the system browser.
    view.webContents.setWindowOpenHandler(({ url }) => {
      const target = externalLinkTarget(url);
      if (target) void shell.openExternal(target).catch(() => undefined);
      return { action: "deny" };
    });
    deps.shortcutMenu.attach(view);
    view.webContents.on("will-navigate", (event, url) => {
      if (!isWorkbench(url)) event.preventDefault();
    });
    view.once("closed", () => {
      lifetime.abort();
      window = undefined;
      clearTimeout(revealTimer);
      updateUi.resumeFrame = undefined;
      updateUi.resumeTab = undefined;
      // No focused Terminal once the window is closed.
      services
        .hostRequest("/api/handoff/focus", { terminal: null, since: Date.now() })
        .catch((error: unknown) => console.error(error));
    });
    void loadWorkbench(view, lifetime.signal, restored?.url ?? initialUrl).catch(
      (error: unknown) => {
        if (!lifetime.signal.aborted) console.error(error);
      },
    );
  }

  /**
   * Never leave the window blank. A first managed start may briefly wait for an old Desktop or
   * signature checks, so allow a short grace period before showing This computer Settings, which
   * explains the service state and offers recovery. The workbench loads once the service serves.
   */
  async function loadWorkbench(view: BrowserWindow, signal: AbortSignal, targetUrl: string) {
    if (services.managedHost && !services.managedHost.serving) {
      if (!services.managedHost.intentionallyOffline)
        await Promise.race([
          services.managedHost.whenServing(signal),
          delay(managedStartupGraceMs, undefined, { signal }),
        ]);
      if (!services.managedHost.serving) {
        await view.loadURL(new URL("/?settings=general", workbenchUrl).href);
        await services.managedHost.whenServing(signal);
        // Reloading keeps This computer Settings open on top of the now available workbench.
        if (!signal.aborted) view.webContents.reload();
        return;
      }
    }
    await view.loadURL(targetUrl);
  }

  function showWindow() {
    if (services.quitGuard.restartingForUpdate) return;
    if (updateUi.resumeFrame) return;
    if (!window) {
      openWindow();
      return;
    }
    if (window.view.isMinimized()) window.view.restore();
    window.view.focus();
  }

  function openJoinWindow(targetUrl: string) {
    if (services.quitGuard.restartingForUpdate) return;
    if (!window) {
      openWindow(targetUrl);
      return;
    }
    if (window.view.isMinimized()) window.view.restore();
    window.view.focus();
    void window.view.loadURL(targetUrl).catch((error: unknown) => {
      if (window && !window.lifetime.signal.aborted) console.error(error);
    });
  }

  return {
    getWindow: () => window,
    openWindow,
    showWindow,
    openJoinWindow,
  };
}
