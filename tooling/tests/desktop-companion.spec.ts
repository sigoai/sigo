import { mkdtempSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

import { expect, test, type ElectronApplication } from "@playwright/test";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { routeGitHub, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { runCompanion } from "./companion-fixture.ts";
import {
  answerQuitDialog,
  clickTray,
  launchDesktop,
  quitDialogs,
  signInDesktop,
  trayLabels,
  trayStatus,
} from "./desktop-fixture.ts";

// Desktop built-in Companion: sign-in uses @better-auth/electron (system browser handled by test stub, GitHub by fixture),
// then this computer appears online in Web "My computers"; Companion stays online after window close and stops when the app quits.
// Tray (SIGO-69): first line shows Companion status; quitting while online via tray, app menu, or app.quit() requires confirmation,
// and canceling keeps the app and Companion running.
// Tray menu is recorded by desktop-tray-probe.cjs; confirmation dialogs are answered by a fixture stub without native UI.

let site: AccountSite | undefined;
let root: string | undefined;
let app: ElectronApplication | undefined;
let cli: ReturnType<typeof runCompanion> | undefined;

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

/** Companion utility process hosted by the main process. */
function companionPids(electron: ElectronApplication) {
  return electron.evaluate(({ app: electronApp }) =>
    electronApp
      .getAppMetrics()
      .filter((metric) => metric.type === "Utility" && metric.name === "Sigo Companion")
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

test("Desktop sign-in lists computer online in Web, stays online after window close, and stops Companion after tray quit confirmation @desktop", async ({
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

  const [companion] = await companionPids(app);
  expect(companion).toBeDefined();
  await window.close();
  // After closing the window, app and Companion stay alive and tray shows "Online".
  await expect.poll(() => trayStatus(app!)).toBe("Online");
  await page.waitForTimeout(11_000);
  expect(alive(companion!)).toBe(true);
  await page.reload();
  await expect(row).toContainText(/Online · \d+ ms/, { timeout: 20_000 });

  // Simulate Companion crash: tray shows "Restarting Companion", then returns to "Online".
  process.kill(companion!, "SIGKILL");
  await expect.poll(() => trayStatus(app!), { intervals: [50] }).toBe("Restarting Companion");
  await expect.poll(() => trayStatus(app!), { timeout: 20_000 }).toBe("Online");
  const [restarted] = await companionPids(app);
  expect(restarted).toBeDefined();
  expect(restarted).not.toBe(companion);
  await page.reload();
  await expect(row).toContainText(/Online · \d+ ms/, { timeout: 20_000 });

  // Quitting from tray while online requires confirmation; canceling keeps app and Companion alive.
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

  // Confirm quit: app exits, Companion stops, and this computer turns offline on Web.
  await answerQuitDialog(app, "quit");
  await quitFromTray(app);
  app = undefined;
  expect(alive(restarted!)).toBe(false);
  await expect(row).toContainText("Offline", { timeout: 20_000 });
});

test("CLI Companion running first shows external holder in tray, and tray quit skips confirmation when signed out @desktop", async () => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "需要可运行 Electron 的图形会话。");
  test.setTimeout(90_000);
  root = mkdtempSync("/tmp/hbdc-");
  site = await startAccountSite({ github: fakeGitHub() });

  // Same isolated directories as the desktop fixture: CLI Companion acquires the state directory first.
  cli = runCompanion({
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
  await expect.poll(() => trayStatus(app!)).toBe("Companion running via CLI");
  expect(await companionPids(app)).toEqual([]);

  // After CLI exits, desktop takes over hosting and shows "Signed out" in the tray.
  await cli.stop();
  cli = undefined;
  await expect.poll(() => trayStatus(app!), { timeout: 15_000 }).toBe("Signed out");

  // Offline: quitting skips confirmation and exits immediately (stub is set to cancel, so a prompt would block exit).
  await answerQuitDialog(app, "cancel");
  await quitFromTray(app);
  app = undefined;
});
