import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { expect, test, type ElectronApplication } from "@playwright/test";
import { z } from "zod";

import { clickTray, launchDesktop, trayLabels } from "./desktop-fixture.ts";

// Desktop non-intrusive update prompts (SIGO-546, ADR-0051): verifies one-time Sonner toast
// dismissal persistence across reload and app restart, re-showing on a newer release version,
// dynamic system tray update entry placement and click handling, and the non-dismissible
// minimumVersion upgrade banner persisting cleanly across Computer and Bot views.

function manifestBody(
  version: string,
  options?: { minimumVersion?: string; mode?: "auto" | "manual" },
) {
  const url = `https://github.com/sigoai/sigo/releases/tag/desktop-v${version}`;
  const mode = options?.mode ?? "manual";
  return JSON.stringify({
    schemaVersion: 1,
    channel: "stable",
    version,
    publishedAt: "2026-12-09T12:00:00Z",
    paused: false,
    ...(options?.minimumVersion && { minimumVersion: options.minimumVersion }),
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

async function startMockUpdateServer(getBody: () => string) {
  let requests = 0;
  server = createServer((_req, res) => {
    requests += 1;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(getBody());
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    requestCount: () => requests,
  };
}

test("Desktop update toast persists dismissal across reload/restart, re-shows on newer version, and syncs tray entry @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires a graphical session able to run Electron.",
  );
  test.setTimeout(90_000);
  root = mkdtempSync("/tmp/hbdu-prompts-");

  let servedVersion = "0.1.0";
  const mock = await startMockUpdateServer(() => manifestBody(servedVersion));

  const launchEnv = {
    SIGO_UPDATES_URL: mock.origin,
    SIGO_TEST_APP_VERSION: "0.1.0",
    SIGO_TEST_UPDATE_STARTUP_DELAY_MS: "50",
  };

  app = await launchDesktop(root, undefined, { env: launchEnv });
  let electron = app;
  let window = await electron.firstWindow({ timeout: 15_000 });
  await expect(window).toHaveURL(/\/computers\//, { timeout: 15_000 });

  const trayActionLabels = (target: ElectronApplication) =>
    trayLabels(target).then((labels) => labels.slice(1));

  // Wait for initial up-to-date check: tray stays compact with no update item and no toast appears.
  await expect.poll(() => mock.requestCount(), { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
  await expect.poll(() => trayActionLabels(electron)).toEqual(["Open Sigo", "---", "Quit Sigo"]);
  await expect(window.getByText(/Sigo v0\.\d+\.\d+ is/)).toHaveCount(0);

  // Publish v0.2.0 and check for updates: tray inserts Download Update right under Open Sigo and toast appears.
  servedVersion = "0.2.0";
  await window.evaluate(() => Reflect.get(window, "desktopWorkbench").updates.check());

  await expect
    .poll(() => trayActionLabels(electron))
    .toEqual(["Open Sigo", "Download Update (v0.2.0)", "---", "Quit Sigo"]);

  // Clicking the tray update item opens the validated GitHub Release URL.
  await clickTray(electron, "Download Update (v0.2.0)");
  await expect
    .poll(() => electron.evaluate(() => Reflect.get(globalThis, "openedUrls") as string[]))
    .toEqual(["https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0"]);

  // One-time persistent Sonner toast appears with Download update and Later buttons.
  await expect(window.getByText("Sigo v0.2.0 is available")).toBeVisible();
  await expect(window.getByRole("button", { name: "Download update" })).toBeVisible();
  await window.getByRole("button", { name: "Later" }).click();
  await expect(window.getByText("Sigo v0.2.0 is available")).toHaveCount(0);

  // Dismissal persists to userData/update-preferences.json with 0600 permissions.
  const prefsPath = join(root, "desktop", "update-preferences.json");
  await expect
    .poll(() => (existsSync(prefsPath) ? JSON.parse(readFileSync(prefsPath, "utf8")) : null))
    .toEqual({ autoDownload: true, dismissedVersion: "0.2.0" });
  expect(process.platform === "win32" ? 0o600 : statSync(prefsPath).mode & 0o777).toBe(0o600);

  // Reloading the workbench window does not re-show the toast for v0.2.0, while tray and app menu keep the action.
  await window.reload();
  await expect(window).toHaveURL(/\/computers\//, { timeout: 15_000 });
  await expect
    .poll(() => trayActionLabels(electron))
    .toEqual(["Open Sigo", "Download Update (v0.2.0)", "---", "Quit Sigo"]);
  const appMenuLabel = await electron.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById("desktop-update-action");
    return item?.label;
  });
  expect(appMenuLabel).toBe("Download Update (v0.2.0)...");
  await expect(window.getByText("Sigo v0.2.0 is available")).toHaveCount(0);

  // Restarting Desktop with the same userData still suppresses the toast for v0.2.0.
  const requestsBeforeRestart = mock.requestCount();
  await electron.close();
  app = undefined;

  app = await launchDesktop(root, undefined, { env: launchEnv });
  electron = app;
  window = await electron.firstWindow({ timeout: 15_000 });
  await expect(window).toHaveURL(/\/computers\//, { timeout: 15_000 });
  await expect
    .poll(() => mock.requestCount(), { timeout: 10_000 })
    .toBeGreaterThan(requestsBeforeRestart);
  await expect
    .poll(() => trayActionLabels(electron))
    .toEqual(["Open Sigo", "Download Update (v0.2.0)", "---", "Quit Sigo"]);
  await expect(window.getByText("Sigo v0.2.0 is available")).toHaveCount(0);

  // Bumping the server to v0.3.0 re-shows the toast and updates the tray label.
  servedVersion = "0.3.0";
  await window.evaluate(() => Reflect.get(window, "desktopWorkbench").updates.check());
  await expect(window.getByText("Sigo v0.3.0 is available")).toBeVisible();
  await expect
    .poll(() => trayActionLabels(electron))
    .toEqual(["Open Sigo", "Download Update (v0.3.0)", "---", "Quit Sigo"]);
});

test("minimumVersion renders a non-dismissible top banner across Computer and Bot views without toast duplication @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires a graphical session able to run Electron.",
  );
  test.setTimeout(90_000);
  root = mkdtempSync("/tmp/hbdu-required-");

  const mock = await startMockUpdateServer(() =>
    manifestBody("0.2.0", { minimumVersion: "0.2.0" }),
  );

  app = await launchDesktop(root, undefined, {
    env: {
      SIGO_UPDATES_URL: mock.origin,
      SIGO_TEST_APP_VERSION: "0.1.0",
      SIGO_TEST_UPDATE_STARTUP_DELAY_MS: "50",
    },
  });
  const electron = app;
  const window = await electron.firstWindow({ timeout: 15_000 });
  await expect(window).toHaveURL(/\/computers\//, { timeout: 15_000 });
  const computerUrl = window.url();

  // Required update banner renders below the 38px titlebar/tab row with no dismiss control and no duplicate toast.
  const banner = window.getByRole("region", { name: "Update required" });
  await expect(banner).toBeVisible({ timeout: 10_000 });
  await expect(banner).toContainText("Update to Sigo v0.2.0 required");
  await expect(banner.getByRole("button", { name: /close|dismiss|later/i })).toHaveCount(0);
  await expect(window.getByText("Sigo v0.2.0 is available")).toHaveCount(0);

  const computerBannerBox = await banner.boundingBox();
  expect(computerBannerBox).not.toBeNull();
  expect(computerBannerBox!.y).toBeGreaterThanOrEqual(36);

  // Release notes and Download update links open the validated release URL.
  await banner.getByRole("button", { name: "Release notes" }).click();
  await banner.getByRole("button", { name: "Download update" }).click();
  await expect
    .poll(() => electron.evaluate(() => Reflect.get(globalThis, "openedUrls") as string[]))
    .toEqual([
      "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0",
      "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0",
    ]);

  // Create a Bot and switch into its Bot view: banner stays persistently visible without overlapping the Bot header.
  const createdBot: unknown = await window.evaluate(async () => {
    const response = await fetch("/api/bots/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "UpdateCheckBot",
        preset: "blank",
        avatar: { seed: 2, tone: 1 },
      }),
    });
    if (!response.ok) throw new Error(`Failed to create bot: ${response.status}`);
    return response.json();
  });
  const botId = z.object({ bot: z.object({ id: z.string() }) }).parse(createdBot).bot.id;

  const envMatch = /\/computers\/([^/?#]+)/.exec(computerUrl);
  expect(envMatch?.[1]).toBeTruthy();
  await window.goto(`sigo-local://workbench/computers/${envMatch![1]}/bots/${botId}`);

  const botShell = window.locator('[data-slot="bot-chat-shell"]');
  await expect(botShell).toBeVisible({ timeout: 15_000 });
  await expect(banner).toBeVisible();

  const botBannerBox = await banner.boundingBox();
  const botHeaderBox = await window.locator('[data-slot="bot-chat-header"]').boundingBox();
  expect(botBannerBox).not.toBeNull();
  expect(botHeaderBox).not.toBeNull();
  expect(botBannerBox!.y + botBannerBox!.height).toBeLessThanOrEqual(botHeaderBox!.y + 1);

  // Navigating back to the Computer view keeps the required banner visible.
  await window.goto(computerUrl);
  await expect(banner).toBeVisible();
});
