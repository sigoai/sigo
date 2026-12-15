import { mkdtempSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

import { expect, test, type ElectronApplication } from "@playwright/test";

import { findServingHostDaemon } from "../../apps/desktop/src/host-daemon-client.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { routeGitHub, startAccountSite, type AccountSite } from "./account-fixture.ts";
import {
  answerQuitDialog,
  clickTray,
  launchDesktop,
  quitDialogs,
  signInDesktop,
  trayLabels,
  trayStatus,
} from "./desktop-fixture.ts";
import { runHostDaemon } from "./host-daemon-fixture.ts";
import { isProtoTestBackend } from "./proto-backend/switch.ts";

// Desktop built-in Host daemon: sign-in uses @better-auth/electron (system browser handled by test stub, GitHub by fixture),
// then this computer appears online in Web "My computers"; Host daemon stays online after window close and stops when the app quits.
// Tray (SIGO-69): first line shows Host daemon status; quitting while online via tray, app menu, or app.quit() requires confirmation,
// and canceling keeps the app and Host daemon running.
// Tray menu is recorded by desktop-tray-probe.cjs; confirmation dialogs are answered by a fixture stub without native UI.

let site: AccountSite | undefined;
let root: string | undefined;
let app: ElectronApplication | undefined;
let cli: ReturnType<typeof runHostDaemon> | undefined;

test.afterEach(async () => {
  await cli?.stop();
  await app?.close();
  await site?.dispose();
  if (root) rmSync(root, { recursive: true, force: true });
  cli = undefined;
  app = undefined;
  site = undefined;
  root = undefined;
});

/** Host daemon process hosted by the main process (utility process under orpc; Desktop-owned Rust daemon under proto). */
async function hostDaemonPids(electron: ElectronApplication): Promise<number[]> {
  if (isProtoTestBackend()) {
    if (!root) return [];
    const holder = await findServingHostDaemon(
      join(root, "state"),
      AbortSignal.timeout(1_500),
      undefined,
      "proto",
    ).catch(() => undefined);
    return holder?.host === "desktop" ? [holder.pid] : [];
  }
  return electron.evaluate(({ app: electronApp }) =>
    electronApp
      .getAppMetrics()
      .filter((metric) => metric.type === "Utility" && metric.name === "Sigo Host daemon")
      .map((metric) => metric.pid),
  );
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Click "Quit Sigo" in the tray and wait for the app to exit. */
async function quitFromTray(electron: ElectronApplication) {
  const closed = electron.waitForEvent("close");
  await clickTray(electron, "Quit Sigo");
  await closed;
}

test("Desktop sign-in lists computer online in Web, stays online after window close, and stops Host daemon after tray quit confirmation @desktop", async ({
  page,
}) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "需要可运行 Electron 的图形会话。");
  test.setTimeout(120_000);
  root = mkdtempSync("/tmp/hbdc-");
  const github = fakeGitHub();
  site = await startAccountSite({ github });
  const { service } = site;

  app = await launchDesktop(root, service.origin);
  const window = await app.firstWindow({ timeout: 10_000 });
  const account = window.getByRole("region", { name: "Account" });
  // Tray menu: status line, Open Sigo, separator, Quit Sigo; signed out initially.
  await expect
    .poll(() => trayLabels(app!))
    .toEqual(["Signed out", "Open Sigo", "---", "Quit Sigo"]);
  await signInDesktop(app, window, service, github);
  await expect(account).toContainText("Ada Lovelace");
  await expect(account).toContainText("end-to-end encrypted");

  // Sign into Web with the same GitHub account; this desktop appears online in "My computers".
  await routeGitHub(page, github);
  await page.goto(site.entry);
  await page.getByRole("button", { name: "Continue with GitHub" }).click();
  const row = page.getByRole("listitem", { name: hostname() });
  await expect(row).toContainText(/Online · \d+ ms/, { timeout: 20_000 });

  const [hostDaemon] = await hostDaemonPids(app);
  expect(hostDaemon).toBeDefined();
  await window.close();
  // After closing the window, app and Host daemon stay alive and tray shows "Online".
  await expect.poll(() => trayStatus(app!)).toBe("Online");
  await page.waitForTimeout(11_000);
  expect(alive(hostDaemon!)).toBe(true);
  await page.reload();
  await expect(row).toContainText(/Online · \d+ ms/, { timeout: 20_000 });

  // Simulate Host daemon crash: tray shows "Restarting computer service", then returns to "Online".
  process.kill(hostDaemon!, "SIGKILL");
  await expect
    .poll(() => trayStatus(app!), { intervals: [50] })
    .toBe("Restarting computer service");
  await expect.poll(() => trayStatus(app!), { timeout: 20_000 }).toBe("Online");
  const [restarted] = await hostDaemonPids(app);
  expect(restarted).toBeDefined();
  expect(restarted).not.toBe(hostDaemon);
  await page.reload();
  await expect(row).toContainText(/Online · \d+ ms/, { timeout: 20_000 });

  // Quitting from tray while online requires confirmation; canceling keeps app and Host daemon alive.
  await answerQuitDialog(app, "cancel");
  await clickTray(app, "Quit Sigo");
  await expect.poll(async () => (await quitDialogs(app!)).length).toBe(1);
  const [prompt] = await quitDialogs(app);
  expect(`${prompt?.message} ${prompt?.detail}`).toContain(
    "Your phone will not be able to connect to this computer after quitting.",
  );
  await page.waitForTimeout(1_000);
  expect(alive(restarted!)).toBe(true);
  expect(await trayStatus(app)).toBe("Online");

  // Quitting outside tray (app menu, Dock, Cmd+Q) also confirms first; canceling keeps running.
  await app.evaluate(({ app: electronApp }) => electronApp.quit());
  await expect.poll(async () => (await quitDialogs(app!)).length).toBe(2);
  await page.waitForTimeout(1_000);
  expect(alive(restarted!)).toBe(true);
  expect(await trayStatus(app)).toBe("Online");
  // macOS Cmd+Q, app menu "Quit", and Dock "Quit" all send terminate: to NSApp and go through the same gate.
  if (process.platform === "darwin") {
    await app.evaluate(({ Menu }) => Menu.sendActionToFirstResponder("terminate:"));
    await expect.poll(async () => (await quitDialogs(app!)).length).toBe(3);
    await page.waitForTimeout(1_000);
    expect(alive(restarted!)).toBe(true);
  }

  // Confirm quit: app exits, Host daemon stops, and this computer turns offline on Web.
  await answerQuitDialog(app, "quit");
  await quitFromTray(app);
  app = undefined;
  expect(alive(restarted!)).toBe(false);
  await expect(row).toContainText("Offline", { timeout: 20_000 });
});

test("CLI Host daemon running first shows external holder in tray, and tray quit skips confirmation when signed out @desktop", async () => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "需要可运行 Electron 的图形会话。");
  test.setTimeout(90_000);
  root = mkdtempSync("/tmp/hbdc-");
  site = await startAccountSite({ github: fakeGitHub() });

  // Same isolated directories as the desktop fixture: CLI Host daemon acquires the state directory first.
  cli = runHostDaemon({
    PATH: process.env.PATH,
    HOME: root,
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
    SIGO_STATE_DIR: join(root, "state"),
    SIGO_PORT: "0",
  });
  await cli.origin;

  app = await launchDesktop(root, site.service.origin);
  await expect.poll(() => trayStatus(app!)).toBe("Computer service running via CLI");
  expect(await hostDaemonPids(app)).toEqual([]);

  // After CLI exits, desktop takes over hosting and shows "Signed out" in the tray.
  await cli.stop();
  cli = undefined;
  await expect.poll(() => trayStatus(app!), { timeout: 15_000 }).toBe("Signed out");

  // Offline: quitting skips confirmation and exits immediately (stub is set to cancel, so a prompt would block exit).
  await answerQuitDialog(app, "cancel");
  await quitFromTray(app);
  app = undefined;
});
