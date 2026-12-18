// Controllable `electron-updater` harness and mock manifest helpers for Desktop update E2E.
import { fileURLToPath } from "node:url";

import type { ElectronApplication, Page } from "@playwright/test";
import { expect } from "@playwright/test";

const desktopEntryUrl = new URL("../../apps/desktop-electron/package.json", import.meta.url);
const desktopPkgPath = fileURLToPath(desktopEntryUrl);

export function manifestBody(version = "0.2.0", mode: "auto" | "manual" = "auto") {
  const url = `https://github.com/sigoai/sigo/releases/tag/desktop-v${version}`;
  return JSON.stringify({
    schemaVersion: 1,
    channel: "stable",
    version,
    publishedAt: "2026-12-09T12:00:00Z",
    paused: false,
    releaseNotesUrl: url,
    feedPath: `releases/v${version}/`,
    platforms: {
      "darwin-arm64": { mode, downloadUrl: url },
      "darwin-x64": { mode, downloadUrl: url },
      "linux-x64": { mode, downloadUrl: url },
      "linux-arm64": { mode, downloadUrl: url },
      "win32-x64": { mode: "manual", downloadUrl: url },
    },
  });
}

/**
 * Installs a controllable mock on the `electron-updater` singleton loaded by `@sigo/desktop-electron` so
 * unpackaged Desktop E2E can drive real `createElectronUpdaterAdapter()` -> `DesktopUpdates` ->
 * `QuitGuard` -> IPC -> Settings UI and Sigo menu transitions without touching production code.
 */
export async function installUpdaterHarness(electron: ElectronApplication) {
  await electron.evaluate(({ app: electronApp, BrowserWindow }, pkgPath) => {
    const { createRequire } = process.getBuiltinModule("node:module");
    const desktopRequire = createRequire(pkgPath);
    const updaterMod = desktopRequire("electron-updater") as {
      autoUpdater: {
        autoDownload: boolean;
        autoInstallOnAppQuit: boolean;
        autoRunAppAfterInstall: boolean;
        setFeedURL: (options: unknown) => void;
        checkForUpdates: () => Promise<unknown>;
        downloadUpdate: () => Promise<string[]>;
        quitAndInstall: (isSilent?: boolean, isForceRunAfter?: boolean) => void;
        emit: (event: string, ...args: unknown[]) => boolean;
      };
    };
    const updater = updaterMod.autoUpdater;
    const state = {
      feedCalls: [] as unknown[],
      downloadCalls: 0,
      installCalls: [] as {
        isSilent: boolean | undefined;
        isForceRunAfter: boolean | undefined;
        autoRunAppAfterInstall: boolean;
      }[],
      installVisibility: [] as boolean[][],
      failInstall: false,
      // QuitGuard has already released the lock. Let Electron close its child processes normally.
      finishInstall: () => electronApp.quit(),
      lockReleased: 0,
      finishDownload: null as (() => void) | null,
      progressPercent: 45,
    };

    const originalReleaseLock = electronApp.releaseSingleInstanceLock.bind(electronApp);
    electronApp.releaseSingleInstanceLock = () => {
      state.lockReleased += 1;
      originalReleaseLock();
    };

    updater.setFeedURL = (options: unknown) => {
      state.feedCalls.push(options);
    };
    updater.checkForUpdates = async () => ({ isUpdateAvailable: true });
    updater.downloadUpdate = () =>
      new Promise<string[]>((resolve) => {
        state.downloadCalls += 1;
        updater.emit("download-progress", {
          percent: state.progressPercent,
          transferred: state.progressPercent * 100,
          total: 10_000,
        });
        state.finishDownload = () => {
          updater.emit("update-downloaded", { version: "0.2.0" });
          resolve(["/tmp/Sigo-0.2.0.zip"]);
        };
      });
    updater.quitAndInstall = (isSilent?: boolean, isForceRunAfter?: boolean) => {
      state.installVisibility.push(
        BrowserWindow.getAllWindows().map((window) => window.isVisible()),
      );
      state.installCalls.push({
        isSilent,
        isForceRunAfter,
        autoRunAppAfterInstall: updater.autoRunAppAfterInstall,
      });
      if (isSilent) {
        electronApp.quit();
      } else if (state.failInstall) {
        updater.emit("error", new Error("Test update signature rejected"));
      }
    };

    Reflect.set(globalThis, "__sigoUpdaterHarness", state);
  }, desktopPkgPath);
}

export async function runUpdateMenuAction(app: ElectronApplication) {
  await app.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById("desktop-update-action");
    if (!item?.enabled) throw new Error("Expected an enabled update menu action.");
    item.click();
  });
}

export async function downloadVerifiedUpdate(app: ElectronApplication, page: Page) {
  await installUpdaterHarness(app);
  await app.evaluate(({ powerMonitor }) => {
    powerMonitor.getSystemIdleTime = () => 0;
  });
  await runUpdateMenuAction(app);
  await expect
    .poll(() =>
      app.evaluate(() => Reflect.get(globalThis, "__sigoUpdaterHarness").downloadCalls as number),
    )
    .toBe(1);
  await app.evaluate(() => Reflect.get(globalThis, "__sigoUpdaterHarness").finishDownload());
  await expect(page.getByText("Sigo v0.2.0 is ready")).toBeVisible();
}

export const updateEnvironment = (origin: string, socket: string) => ({
  HC_SOCKET: socket,
  SIGO_UPDATES_URL: origin,
  SIGO_TEST_APP_VERSION: "0.1.0",
  SIGO_TEST_UPDATE_STARTUP_DELAY_MS: "60000",
  ...(process.platform === "linux" && { APPIMAGE: "/tmp/Sigo-0.1.0.AppImage" }),
});
