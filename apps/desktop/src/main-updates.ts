import { app, BrowserWindow, dialog, powerMonitor, shell, ipcMain } from "electron";

import { installSigoCommand } from "./install-host-daemon.ts";
import { isWorkbench } from "./main-agent.ts";
import type { WorkbenchIpcGuard } from "./main-ipc-guard.ts";
import type { DesktopServices, DesktopWindow } from "./main-services.ts";
import type { UpdateUiState } from "./main-types.ts";
import { officialService } from "./official-service.ts";
import { createDesktopShortcutMenu, shortcutChannels } from "./shortcuts.ts";
import { trayUpdateAction, type SigoTray } from "./tray.ts";
import { DesktopUpdateHandoff } from "./update-handoff.ts";
import { resolveUpdateOrigin } from "./update-manifest.ts";
import { captureUpdateWindow } from "./update-window.ts";
import { createElectronUpdaterAdapter } from "./updater-adapter.ts";
import {
  DesktopUpdates,
  resolveAppVersion,
  resolveStartupCheckDelayMs,
  updateChannels,
} from "./updates.ts";

const UPDATE_IDLE_SECONDS = 15 * 60;
const UPDATE_IDLE_POLL_MS = 5_000;

export interface DesktopUpdatesDeps {
  services: DesktopServices;
  getWindow(): DesktopWindow | undefined;
  getTray(): SigoTray | undefined;
  showWindow(): void;
  guard: WorkbenchIpcGuard;
  updateUi: UpdateUiState;
}

export interface DesktopUpdatesController {
  readonly updateHandoff: DesktopUpdateHandoff;
  readonly desktopUpdates: DesktopUpdates;
  readonly shortcutMenu: ReturnType<typeof createDesktopShortcutMenu>;
  syncUpdateMenu(): void;
  syncTrayUpdate(): void;
  trySilentUpdate(): void;
  dispose(): void;
}

export function createDesktopUpdatesController(deps: DesktopUpdatesDeps): DesktopUpdatesController {
  const { services, guard, updateUi } = deps;
  const resolvedUpdateOrigin = resolveUpdateOrigin(process.env.SIGO_UPDATES_URL);
  const updateHandoff = new DesktopUpdateHandoff(
    app.getPath("userData"),
    resolveAppVersion(app.getVersion(), app.isPackaged),
    isWorkbench,
  );
  let syncUpdateMenu: (() => void) | undefined;

  const desktopUpdates = new DesktopUpdates({
    userData: app.getPath("userData"),
    appVersion: app.getVersion(),
    isPackaged: app.isPackaged,
    adapter: createElectronUpdaterAdapter({
      allowUnpackaged: !app.isPackaged && resolvedUpdateOrigin?.isOverride === true,
    }),
    async prepareInstall(update, relaunch) {
      const current = deps.getWindow();
      const captured = relaunch && current && (await captureUpdateWindow(current.view, isWorkbench));
      return updateHandoff.prepare(update, captured || undefined);
    },
    quitForUpdate: async (install) => {
      try {
        return await services.quitGuard.quitForUpdate(install);
      } catch (error: unknown) {
        if (!services.isDev && services.legacy)
          void services.legacy.resume().catch((error: unknown) => console.error(error));
        if (!deps.getWindow()) deps.showWindow();
        throw error;
      }
    },
    openExternal: (url) => shell.openExternal(url),
    onChange: (snapshot) => {
      syncUpdateMenu?.();
      deps.getWindow()?.view.webContents.send(updateChannels.changed, snapshot);
      if (
        snapshot.status === "downloaded" &&
        !snapshot.installFailed &&
        !BrowserWindow.getAllWindows().length
      )
        queueMicrotask(trySilentUpdate);
    },
  });

  function trySilentUpdate() {
    if (!desktopUpdates.hasDownloadedUpdate()) return;
    const relaunch = BrowserWindow.getAllWindows().length > 0;
    void desktopUpdates.installSilently(relaunch, () => {
      if (!relaunch) return BrowserWindow.getAllWindows().length === 0;
      const current = deps.getWindow();
      return (
        current !== undefined &&
        BrowserWindow.getAllWindows().length === 1 &&
        powerMonitor.getSystemIdleTime() >= UPDATE_IDLE_SECONDS
      );
    });
  }
  const idleUpdateTimer = setInterval(trySilentUpdate, UPDATE_IDLE_POLL_MS);

  function syncTrayUpdate() {
    deps.getTray()?.setUpdateAction(
      trayUpdateAction(desktopUpdates.state(), {
        download: () => void desktopUpdates.download(),
        install: () => void desktopUpdates.install(),
        openDownloadPage: () => void desktopUpdates.openDownloadPage(),
      }),
    );
  }

  const shortcutMenu = createDesktopShortcutMenu({
    updateItem: desktopUpdates.menuItem(),
    ...(services.hasBundledRuntime && {
      installCommand: () => {
        void installSigoCommand({
          executable: services.bundledRuntime,
          stateDirectory: services.stateDirectory,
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
    guard.assertWorkbench(event);
    return desktopUpdates.state();
  });
  ipcMain.handle(updateChannels.check, (event) => {
    guard.assertWorkbench(event);
    return desktopUpdates.check({ manual: true });
  });
  ipcMain.handle(updateChannels.download, (event) => {
    guard.assertWorkbench(event);
    return desktopUpdates.download();
  });
  ipcMain.handle(updateChannels.install, (event) => {
    guard.assertWorkbench(event);
    return desktopUpdates.install();
  });
  ipcMain.handle(updateChannels.setAutoDownload, (event, enabled: unknown) => {
    guard.assertWorkbench(event);
    return desktopUpdates.setAutoDownload(enabled);
  });
  ipcMain.handle(updateChannels.dismissVersion, (event, version: unknown) => {
    guard.assertWorkbench(event);
    return desktopUpdates.dismissVersion(version);
  });
  ipcMain.handle(updateChannels.openReleaseNotes, (event) => {
    guard.assertWorkbench(event);
    return desktopUpdates.openReleaseNotes();
  });
  ipcMain.handle(updateChannels.openDownloadPage, (event) => {
    guard.assertWorkbench(event);
    return desktopUpdates.openDownloadPage();
  });
  ipcMain.on(updateChannels.resumeTab, (event) => {
    try {
      guard.assertWorkbench(event);
      const tab = updateUi.resumeTab;
      updateUi.resumeTab = undefined;
      event.returnValue = tab ?? null;
    } catch {
      event.returnValue = null;
    }
  });
  ipcMain.handle(updateChannels.resumeFrame, (event) => {
    guard.assertWorkbench(event);
    return (
      updateUi.resumeFrame && { png: updateUi.resumeFrame.png, tab: updateUi.resumeFrame.tab }
    );
  });
  ipcMain.handle(updateChannels.frameShown, (event) => {
    guard.assertWorkbench(event);
    updateUi.resumeFrame?.show();
  });
  ipcMain.handle(updateChannels.takeCompletion, (event) => {
    guard.assertWorkbench(event);
    const completed = updateHandoff.takeCompletion();
    if (!completed) return undefined;
    updateUi.installedReleaseNotes = completed.releaseNotesUrl;
    return {
      version: completed.version,
      hasReleaseNotes: updateUi.installedReleaseNotes !== undefined,
    };
  });
  ipcMain.handle(updateChannels.openInstalledReleaseNotes, (event) => {
    guard.assertWorkbench(event);
    if (updateUi.installedReleaseNotes) return shell.openExternal(updateUi.installedReleaseNotes);
  });
  ipcMain.handle(shortcutChannels.snapshot, (event, raw: unknown) => {
    guard.assertWorkbench(event);
    shortcutMenu.sync(raw);
  });
  ipcMain.handle(shortcutChannels.result, (event, raw: unknown) => {
    guard.assertWorkbench(event);
    shortcutMenu.result(raw);
  });
  ipcMain.handle(shortcutChannels.zoom, (event, raw: unknown) => {
    guard.assertWorkbench(event);
    shortcutMenu.zoom(raw);
  });

  return {
    updateHandoff,
    desktopUpdates,
    shortcutMenu,
    syncUpdateMenu: () => syncUpdateMenu?.(),
    syncTrayUpdate,
    trySilentUpdate,
    dispose() {
      stopUpdateScheduler();
      clearInterval(idleUpdateTimer);
      powerMonitor.off("resume", onPowerResume);
    },
  };
}
