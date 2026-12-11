import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type ElectronApplication } from "@playwright/test";

import { evidenceDir, startCore } from "./core-fixture.ts";
import { launchDesktop, quitDialogs } from "./desktop-fixture.ts";

// Desktop in-app auto-update E2E (SIGO-542 + SIGO-545, ADR-0051): verifies anonymous manifest fetch
// over local mock HTTP, silent background failures vs. redacted manual errors, Settings General UI,
// Sigo menu item synchronization across shortcut rebuilds, 0600 preference persistence across
// restart, redacted IPC validation errors, and auto/manual download -> restart state transitions.

const workbench = "sigo-local://workbench/";
const releaseUrl = "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0";
const desktopEntryUrl = new URL("../../apps/desktop/package.json", import.meta.url);
const desktopPkgPath = fileURLToPath(desktopEntryUrl);

function manifestBody(version = "0.2.0", mode: "auto" | "manual" = "auto") {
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
 * Installs a controllable mock on the `electron-updater` singleton loaded by `@sigo/desktop` so
 * unpackaged Desktop E2E can drive real `createElectronUpdaterAdapter()` -> `DesktopUpdates` ->
 * `QuitGuard` -> IPC -> Settings UI and Sigo menu transitions without touching production code.
 */
async function installUpdaterHarness(electron: ElectronApplication) {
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
      // Simulate the native installer's process exit without waiting on the host GUI's quit path.
      finishInstall: () => process.exit(0),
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

let root: string | undefined;
let app: ElectronApplication | undefined;
let server: Server | undefined;

test.afterEach(async () => {
  await app?.close();
  if (server) {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
  }
  if (root) rmSync(root, { recursive: true, force: true });
  app = undefined;
  server = undefined;
  root = undefined;
});

async function startMockUpdateServer(
  handler: (req: { url: string | undefined; headers: IncomingHttpHeaders }) => {
    status: number;
    body: string;
  },
) {
  const requests: { url: string | undefined; headers: IncomingHttpHeaders }[] = [];
  server = createServer((req, res) => {
    const entry = { url: req.url, headers: req.headers };
    requests.push(entry);
    const reply = handler(entry);
    res.writeHead(reply.status, { "Content-Type": "application/json" });
    res.end(reply.body);
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, requests };
}

test("Desktop updates handle silent background failure, manual error, manual download link, menu sync, 0600 prefs persistence across restart, and redacted IPC validation @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires a graphical session able to run Electron.",
  );
  test.setTimeout(90_000);
  root = mkdtempSync("/tmp/hbdu-");

  let mode: "error" | "available" = "error";
  const mock = await startMockUpdateServer(() => {
    if (mode === "error") {
      return { status: 500, body: JSON.stringify({ error: "internal_secret_backend_failure" }) };
    }
    return { status: 200, body: manifestBody("0.2.0", "manual") };
  });

  app = await launchDesktop(root, undefined, {
    env: {
      SIGO_UPDATES_URL: mock.origin,
      SIGO_TEST_APP_VERSION: "0.1.0",
      SIGO_TEST_UPDATE_STARTUP_DELAY_MS: "50",
    },
  });
  const electron = app;
  const window = await electron.firstWindow({ timeout: 15_000 });

  // Wait for the background startup check to hit the local mock server anonymously.
  await expect.poll(() => mock.requests.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
  expect(mock.requests[0]?.url).toBe("/stable/manifest.json");
  expect(mock.requests[0]?.headers.authorization).toBeUndefined();
  expect(mock.requests[0]?.headers.cookie).toBeUndefined();
  expect(
    Object.keys(mock.requests[0]?.headers ?? {}).some((name) => name.startsWith("x-sigo-")),
  ).toBe(false);

  // Open Settings -> General: background failure must remain silent (no error alert).
  await window.goto(`${workbench}?settings=general`);
  const updates = window.getByRole("region", { name: "Updates" });
  await expect(updates.getByText("Version 0.1.0")).toBeVisible();
  await expect(updates.getByRole("alert")).toHaveCount(0);

  // Inspect Sigo menu: update item sits immediately below About Sigo.
  const initialMenu = await electron.evaluate(({ Menu }) => {
    const appMenu = Menu.getApplicationMenu();
    const sigo = appMenu?.items.find((item) => item.label === "Sigo");
    const items = sigo?.submenu?.items ?? [];
    return {
      firstRole: items[0]?.role,
      firstLabel: items[0]?.label,
      secondId: items[1]?.id,
      secondLabel: items[1]?.label,
      secondEnabled: items[1]?.enabled,
    };
  });
  expect(initialMenu).toEqual({
    firstRole: "about",
    firstLabel: "About Sigo",
    secondId: "desktop-update-action",
    secondLabel: "Check for Updates...",
    secondEnabled: true,
  });

  // Trigger manual check while server still returns 500: concise redacted error appears.
  await updates.getByRole("button", { name: "Check for updates" }).click();
  await expect(updates.getByRole("alert")).toContainText(
    "Could not check for updates. Please try again.",
  );
  await expect(updates.getByRole("alert")).not.toContainText("internal_secret_backend_failure");

  // Switch server to serve a valid manual-mode 0.2.0 manifest and check again.
  mode = "available";
  await updates.getByRole("button", { name: "Check for updates" }).click();
  await expect(updates.getByText("Version 0.2.0 available")).toBeVisible();
  await expect(updates.getByRole("alert")).toHaveCount(0);

  // Release notes and Download update open the validated GitHub Release URL.
  await updates.getByRole("button", { name: "Release notes" }).click();
  await updates.getByRole("button", { name: "Download update" }).click();
  await expect
    .poll(() => electron.evaluate(() => Reflect.get(globalThis, "openedUrls") as string[]))
    .toEqual([releaseUrl, releaseUrl]);

  // Verify Sigo menu item updated and survives a shortcut snapshot rebuild.
  const readUpdateMenuItem = () =>
    electron.evaluate(({ Menu }) => {
      const sigo = Menu.getApplicationMenu()?.items.find((item) => item.label === "Sigo");
      const second = sigo?.submenu?.items[1];
      return { id: second?.id, label: second?.label, enabled: second?.enabled };
    });
  await expect.poll(readUpdateMenuItem).toEqual({
    id: "desktop-update-action",
    label: "Download Update (v0.2.0)...",
    enabled: true,
  });

  // Force a shortcut snapshot rebuild via the real preload bridge and confirm menu item persists.
  await window.evaluate(() =>
    Reflect.get(window, "desktopWorkbench").shortcuts.sync({
      document: "updates-e2e-doc",
      generation: 99,
      available: ["open-settings"],
      confirmed: ["open-settings"],
      sidebarCollapsed: false,
    }),
  );
  await expect.poll(readUpdateMenuItem).toEqual({
    id: "desktop-update-action",
    label: "Download Update (v0.2.0)...",
    enabled: true,
  });

  // Triggering the dynamic Sigo menu item executes the current update action (opens download URL).
  await electron.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById("desktop-update-action");
    if (!item?.enabled) throw new Error("Expected desktop-update-action menu item to be enabled.");
    item.click();
  });
  await expect
    .poll(() => electron.evaluate(() => Reflect.get(globalThis, "openedUrls") as string[]))
    .toEqual([releaseUrl, releaseUrl, releaseUrl]);

  // Toggle Automatically download updates OFF and confirm 0600 persistence in userData (not SIGO_STATE_DIR).
  const autoSwitch = updates.getByRole("switch", { name: "Automatically download updates" });
  await expect(autoSwitch).toBeChecked();
  await autoSwitch.click();
  await expect(autoSwitch).not.toBeChecked();

  const userDataPrefs = join(root, "desktop", "update-preferences.json");
  const stateDirPrefs = join(root, "state", "update-preferences.json");
  expect(existsSync(userDataPrefs)).toBe(true);
  expect(existsSync(stateDirPrefs)).toBe(false);
  expect(JSON.parse(readFileSync(userDataPrefs, "utf8"))).toEqual({ autoDownload: false });
  expect(process.platform === "win32" ? 0o600 : statSync(userDataPrefs).mode & 0o777).toBe(0o600);

  // Invalid IPC payloads return stable generic errors without leaking Zod internals.
  const invalidToggle = await window.evaluate(() =>
    Reflect.get(window, "desktopWorkbench")
      .updates.setAutoDownload("yes")
      .then(
        () => "accepted",
        (error: unknown) => String(error),
      ),
  );
  expect(invalidToggle).toContain("Invalid update setting.");
  expect(invalidToggle).not.toMatch(/expected|invalid_type|ZodError/);

  const invalidDismiss = await window.evaluate(() =>
    Reflect.get(window, "desktopWorkbench")
      .updates.dismissVersion("not-a-semver")
      .then(
        () => "accepted",
        (error: unknown) => String(error),
      ),
  );
  expect(invalidDismiss).toContain("Invalid update version.");
  expect(invalidDismiss).not.toMatch(/expected|invalid_string|invalid_format|ZodError/);

  // Restart Electron against the same userData directory and verify autoDownload=false persists.
  await app.close();
  app = await launchDesktop(root, undefined, {
    env: {
      SIGO_UPDATES_URL: mock.origin,
      SIGO_TEST_APP_VERSION: "0.1.0",
      SIGO_TEST_UPDATE_STARTUP_DELAY_MS: "60000",
    },
  });
  const restartedWindow = await app.firstWindow({ timeout: 15_000 });
  await restartedWindow.goto(`${workbench}?settings=general`);
  const restartedUpdates = restartedWindow.getByRole("region", { name: "Updates" });
  await expect(
    restartedUpdates.getByRole("switch", { name: "Automatically download updates" }),
  ).not.toBeChecked();
});

test("Desktop auto-updates transition through downloading progress, downloaded, Restart to update, and honor autoDownload=false across restart @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires a graphical session able to run Electron.",
  );
  test.skip(
    process.platform === "win32",
    "Windows remains manual mode until Authenticode signing is configured.",
  );
  test.setTimeout(90_000);
  root = mkdtempSync("/tmp/hbdu-auto-");

  const mock = await startMockUpdateServer(() => ({
    status: 200,
    body: manifestBody("0.2.0", "auto"),
  }));

  const env: Record<string, string> = {
    SIGO_UPDATES_URL: mock.origin,
    SIGO_TEST_APP_VERSION: "0.1.0",
    SIGO_TEST_UPDATE_STARTUP_DELAY_MS: "60000",
    ...(process.platform === "linux" && { APPIMAGE: "/tmp/Sigo-0.1.0.AppImage" }),
  };

  // Launch 1 (autoDownload=true by default): checking immediately triggers background download.
  app = await launchDesktop(root, undefined, { env });
  await installUpdaterHarness(app);
  const window = await app.firstWindow({ timeout: 15_000 });
  await window.goto(`${workbench}?settings=general`);

  const updates = window.getByRole("region", { name: "Updates" });
  await updates.getByRole("button", { name: "Check for updates" }).click();

  await expect(updates.getByText("Downloading update (45%)...")).toBeVisible();
  await expect(
    updates.getByRole("progressbar", { name: "Update download progress" }),
  ).toHaveAttribute("aria-valuenow", "45");
  await expect
    .poll(() =>
      app!.evaluate(({ Menu }) => {
        const item = Menu.getApplicationMenu()?.getMenuItemById("desktop-update-action");
        return { label: item?.label, enabled: item?.enabled };
      }),
    )
    .toEqual({ label: "Downloading Update (45%)...", enabled: false });

  // Finish the download and verify Settings + Sigo menu transition to downloaded.
  await app.evaluate(() => {
    const harness = Reflect.get(globalThis, "__sigoUpdaterHarness") as {
      finishDownload: (() => void) | null;
    };
    harness.finishDownload?.();
  });

  await expect(updates.getByRole("button", { name: "Restart to update" })).toBeVisible();
  await expect
    .poll(() =>
      app!.evaluate(({ Menu }) => {
        const item = Menu.getApplicationMenu()?.getMenuItemById("desktop-update-action");
        return { label: item?.label, enabled: item?.enabled };
      }),
    )
    .toEqual({ label: "Restart to Update (v0.2.0)...", enabled: true });

  // Turn Automatically download updates OFF, restart Electron, and verify manual-trigger flow.
  const autoSwitch = updates.getByRole("switch", { name: "Automatically download updates" });
  await autoSwitch.click();
  await expect(autoSwitch).not.toBeChecked();

  await app.close();
  app = await launchDesktop(root, undefined, { env });
  await installUpdaterHarness(app);
  await app.evaluate(() => {
    const harness = Reflect.get(globalThis, "__sigoUpdaterHarness") as { progressPercent: number };
    harness.progressPercent = 72;
  });

  const secondWindow = await app.firstWindow({ timeout: 15_000 });
  await secondWindow.goto(`${workbench}?settings=general`);
  const secondUpdates = secondWindow.getByRole("region", { name: "Updates" });
  await expect(
    secondUpdates.getByRole("switch", { name: "Automatically download updates" }),
  ).not.toBeChecked();

  // Manual check with autoDownload=false stops in available_manual without calling downloadUpdate.
  await secondUpdates.getByRole("button", { name: "Check for updates" }).click();
  await expect(secondUpdates.getByText("Version 0.2.0 available")).toBeVisible();
  await expect(secondUpdates.getByRole("button", { name: "Download update" })).toBeVisible();
  const callsBeforeClick = await app.evaluate(
    () =>
      (Reflect.get(globalThis, "__sigoUpdaterHarness") as { downloadCalls: number }).downloadCalls,
  );
  expect(callsBeforeClick).toBe(0);

  // Clicking Download update starts in-app download, syncs progress, then finishes to downloaded.
  await secondUpdates.getByRole("button", { name: "Download update" }).click();
  await expect(secondUpdates.getByText("Downloading update (72%)...")).toBeVisible();
  await app.evaluate(() => {
    const harness = Reflect.get(globalThis, "__sigoUpdaterHarness") as {
      finishDownload: (() => void) | null;
    };
    harness.finishDownload?.();
  });

  // Clicking Restart to update skips quit confirmation, releases single-instance lock, and invokes quitAndInstall(false, true).
  await secondUpdates.getByRole("button", { name: "Restart to update" }).click();
  await expect(
    secondWindow.getByRole("status").filter({ hasText: "Restarting to update Sigo…" }),
  ).toBeVisible();
  await expect
    .poll(() =>
      app!.evaluate(() => {
        const harness = Reflect.get(globalThis, "__sigoUpdaterHarness") as {
          lockReleased: number;
          installCalls: {
            isSilent: boolean | undefined;
            isForceRunAfter: boolean | undefined;
            autoRunAppAfterInstall: boolean;
          }[];
        };
        return {
          lockReleased: harness.lockReleased,
          installCalls: harness.installCalls,
        };
      }),
    )
    .toEqual({
      lockReleased: 1,
      installCalls: [
        {
          isSilent: false,
          isForceRunAfter: true,
          autoRunAppAfterInstall: true,
        },
      ],
    });
  expect(await quitDialogs(app)).toHaveLength(0);
});

test("Desktop update restart hides connection notices through exit and restores the window after a failed install @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" || !process.env.SIGO_TEST_HC,
    "Requires a graphical session able to run Electron and an isolated hc core.",
  );
  test.skip(process.platform === "win32", "Windows remains in manual update mode.");
  test.setTimeout(60_000);
  root = mkdtempSync("/tmp/hbdu-restart-");

  const mock = await startMockUpdateServer(() => ({
    status: 200,
    body: manifestBody("0.2.0", "auto"),
  }));
  const core = await startCore(join(root, "core"), "update-probe");
  try {
    const desktop = await launchDesktop(root, undefined, {
      env: {
        HC_SOCKET: core.socketPath,
        SIGO_UPDATES_URL: mock.origin,
        SIGO_TEST_APP_VERSION: "0.1.0",
        SIGO_TEST_UPDATE_STARTUP_DELAY_MS: "60000",
        ...(process.platform === "linux" && { APPIMAGE: "/tmp/Sigo-0.1.0.AppImage" }),
      },
    });
    app = desktop;
    await installUpdaterHarness(desktop);
    const window = await desktop.firstWindow();
    const terminal = window.getByRole("link", { name: "update-probe", exact: true });
    await terminal.dispatchEvent("click");
    const originalProbe = await core.probe();

    const updates = window.getByRole("region", { name: "Updates" });
    // Use the Settings link to keep the open workbench mounted throughout both restart attempts.
    const settingsUrl = new URL(window.url());
    settingsUrl.searchParams.set("settings", "general");
    await window.goto(settingsUrl.href);
    await updates.getByRole("button", { name: "Check for updates" }).dispatchEvent("click");
    await expect(updates.getByText("Downloading update (45%)...")).toBeVisible();
    await desktop.evaluate(() => {
      const harness = Reflect.get(globalThis, "__sigoUpdaterHarness") as {
        failInstall: boolean;
        finishDownload: () => void;
      };
      harness.failInstall = true;
      harness.finishDownload();
    });

    const restartButton = updates.getByRole("button", { name: "Restart to update" });
    await restartButton.dispatchEvent("click");
    await expect(updates.getByRole("alert")).toHaveText(
      "Could not install the update. Please try again.",
    );
    await expect(restartButton).toBeEnabled();
    expect(
      await desktop.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((window) => window.isVisible()),
      ),
    ).toEqual([true]);
    await window.screenshot({ path: join(evidenceDir("SIGO-680"), "install-failed.png") });
    await window.getByRole("button", { name: "Close settings" }).dispatchEvent("click");
    await expect(terminal).toBeVisible();
    // Wait for the service to recover from the first attempt before measuring the second restart.
    await expect
      .poll(
        () =>
          window.evaluate(async () => {
            const response = await fetch("/api/companion", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: "{}",
            });
            return response.ok;
          }),
        { timeout: 15_000 },
      )
      .toBe(true);
    await expect(
      window.getByText(/connection (lost|closed)|reconnecting/i).filter({ visible: true }),
    ).toHaveCount(0, { timeout: 15_000 });

    const shownConnectionNotices: string[] = [];
    await window.exposeFunction("recordConnectionNotice", (text: string) => {
      shownConnectionNotices.push(text);
    });
    await window.evaluate(() => {
      const report = Reflect.get(window, "recordConnectionNotice") as (text: string) => void;
      const notices =
        '[role="alert"], [role="status"], [aria-live], [data-slot="desktop-core-lost"]';
      const capture = () => {
        for (const element of document.querySelectorAll(notices)) {
          const text = element.textContent ?? "";
          if (element.checkVisibility() && /connection (lost|closed)|reconnecting/i.test(text)) {
            report(text);
          }
        }
      };
      new MutationObserver(capture).observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
      });
    });
    await desktop.evaluate(() => {
      const harness = Reflect.get(globalThis, "__sigoUpdaterHarness") as { failInstall: boolean };
      harness.failInstall = false;
    });
    const updateToast = window.locator("[data-sonner-toast]").filter({
      hasText: "Could not install the update. Please try again.",
    });
    await expect(updateToast).toBeVisible();
    await updateToast.getByRole("button", { name: "Restart to update" }).dispatchEvent("click");

    const restarting = window.getByRole("status").filter({ hasText: "Restarting to update Sigo…" });
    await expect(restarting).toBeVisible();
    await expect(terminal).toBeHidden();
    await expect
      .poll(
        () =>
          desktop.evaluate(() => {
            const harness = Reflect.get(globalThis, "__sigoUpdaterHarness") as {
              installVisibility: boolean[][];
            };
            return harness.installVisibility;
          }),
        { timeout: 10_000 },
      )
      .toEqual([[false], [false]]);
    await window.screenshot({ path: join(evidenceDir("SIGO-680"), "restarting.png") });
    expect(await core.probe()).toMatchObject({ pid: originalProbe.pid, keys: originalProbe.keys });
    const exited = desktop.waitForEvent("close");
    await desktop.evaluate(() => {
      const harness = Reflect.get(globalThis, "__sigoUpdaterHarness") as {
        finishInstall: () => void;
      };
      setImmediate(harness.finishInstall);
    });
    await exited;
    app = undefined;
    expect(shownConnectionNotices).toEqual([]);
  } finally {
    const stillOpen = app;
    app = undefined;
    try {
      await stillOpen?.close();
    } finally {
      await core.stop();
    }
  }
});

test("SIGO_DISABLE_AUTO_UPDATE=1 disables update checks and makes zero network requests @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires a graphical session able to run Electron.",
  );
  test.setTimeout(60_000);
  root = mkdtempSync("/tmp/hbdu-off-");

  const mock = await startMockUpdateServer(() => ({
    status: 200,
    body: manifestBody("0.2.0", "auto"),
  }));

  app = await launchDesktop(root, undefined, {
    env: {
      SIGO_UPDATES_URL: mock.origin,
      SIGO_DISABLE_AUTO_UPDATE: "1",
      SIGO_TEST_APP_VERSION: "0.1.0",
      SIGO_TEST_UPDATE_STARTUP_DELAY_MS: "50",
    },
  });
  const electron = app;
  const window = await electron.firstWindow({ timeout: 15_000 });
  await window.goto(`${workbench}?settings=general`);

  const updates = window.getByRole("region", { name: "Updates" });
  await expect(updates.getByText("Automatic updates are disabled in this build.")).toBeVisible();
  await expect(updates.getByRole("button", { name: "Check for updates" })).toBeDisabled();

  const menuItem = await electron.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById("desktop-update-action");
    return { label: item?.label, enabled: item?.enabled };
  });
  expect(menuItem).toEqual({ label: "Check for Updates...", enabled: false });
  expect(mock.requests).toHaveLength(0);
});
