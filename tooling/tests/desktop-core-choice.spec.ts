import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

import { expect, test, type ElectronApplication, type Page } from "@playwright/test";

import { findServingHostDaemon } from "../../apps/desktop/src/host-daemon-client.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { routeGitHub, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { captureScreen, readProbe, startCore } from "./core-fixture.ts";
import { launchDesktop, signInDesktop } from "./desktop-fixture.ts";
import { isProtoTestBackend } from "./proto-backend/switch.ts";
import { seedTerminalKeyboardCalibration } from "./terminal-keyboard-fixture.ts";

// Persisted core choice: desktop scans two isolated cores locally; after picking one in "Change", the workbench lists only that core's terminals,
// and managed Host daemon exposes only it to Web via relay (after taking control, the probe confirms keystrokes hit that same process). Choice persists across restart;
// stopping the selected core enters "Can't reach local core", allowing switching to the other socket via "Use another socket".

let site: AccountSite | undefined;
let root: string | undefined;
let app: ElectronApplication | undefined;
const cores: Awaited<ReturnType<typeof startCore>>[] = [];

test.afterEach(async () => {
  await app?.close();
  await site?.dispose();
  await Promise.allSettled(cores.splice(0).map((core) => core.stop()));
  if (root) rmSync(root, { recursive: true, force: true });
  app = undefined;
  site = undefined;
  root = undefined;
});

/** Host daemon process managed by the Desktop main process (Rust daemon in proto mode; utility process in legacy orpc mode). */
async function hostDaemonPids(electron: ElectronApplication): Promise<number[]> {
  if (isProtoTestBackend()) {
    if (!root) return [];
    const holder = await findServingHostDaemon(
      join(root, "state"),
      AbortSignal.timeout(1_500),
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

const terminalLink = (page: Page, name: string) => page.getByRole("link", { name, exact: true });
const workbench = "sigo-local://workbench/";

test("desktop core switch updates workbench and managed Host daemon and persists across restart @desktop", async ({
  page,
}) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Requires a graphical session for Electron.");
  test.setTimeout(150_000);
  root = mkdtempSync("/tmp/hbcc-");
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const coreA = await startCore(join(root, "a"), "core-a", join(root, "herdr-core", "core-a.sock"));
  cores.push(coreA);
  const coreB = await startCore(join(root, "b"), "core-b", join(root, "herdr-core", "core-b.sock"));
  cores.push(coreB);

  const github = fakeGitHub();
  site = await startAccountSite({ github });
  app = await launchDesktop(root, site.service.origin);
  let window = await app.firstWindow({ timeout: 10_000 });

  // No saved core choice yet: both scanned cores appear.
  await expect(terminalLink(window, "core-a")).toBeVisible();
  await expect(terminalLink(window, "core-b")).toBeVisible();
  // Workbench does not show core card; it lives in Settings -> General.
  await expect(window.getByRole("region", { name: "Local core" })).toHaveCount(0);
  await window.goto(`${workbench}?settings=account`);
  await signInDesktop(app, window, site.service, github);
  await expect(window.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(window.getByText("This computer is not linked to your account yet")).toHaveCount(0);
  await window.goto(`${workbench}?settings=general`);
  const local = window.getByRole("region", { name: "Local core" });
  await expect(local).toContainText("Connected to ");
  await expect(local).toContainText("2 cores");

  // Change -> pick core-b without restarting Host daemon.
  const [hostDaemonBefore] = await hostDaemonPids(app);
  expect(hostDaemonBefore).toBeDefined();
  await local.getByRole("button", { name: "Change" }).click();
  const picker = window.getByRole("dialog", { name: "Choose core" });
  await expect(picker.getByRole("listitem", { name: "core-a" })).toContainText("terminal");
  await picker
    .getByRole("listitem", { name: "core-b" })
    .getByRole("button", { name: "Use" })
    .click();
  await expect(window.getByRole("region", { name: "Local core" })).toContainText("core-b");
  await window.goto(workbench);
  await expect(terminalLink(window, "core-b")).toBeVisible();
  await expect(terminalLink(window, "core-a")).toHaveCount(0);
  expect(await hostDaemonPids(app)).toEqual([hostDaemonBefore]);

  // Same account in Web over relay only sees core-b.
  await routeGitHub(page, github);
  const screen = await captureScreen(page);
  await seedTerminalKeyboardCalibration(page, site.webOrigin);
  await page.goto(site.entry);
  await page.getByRole("button", { name: "Continue with GitHub" }).click();
  const row = page.getByRole("listitem", { name: hostname() });
  await expect(row).toContainText("Online", { timeout: 20_000 });
  await row.getByRole("link").click();
  await expect(terminalLink(page, "core-b")).toBeVisible({ timeout: 20_000 });
  await expect(terminalLink(page, "core-a")).toHaveCount(0);

  // Take control of core-b's terminal and send a keystroke: with a real core, the probe verifies the receiving pid is in core-b.
  // Host daemon remains the exact same process as before switching cores.
  const before = coreB.monitor ? await readProbe(coreB.monitor) : undefined;
  await terminalLink(page, "core-b").click();
  await expect.poll(screen).toContain("KEYS[]");
  const terminal = page.getByRole("region", { name: "Terminal screen" });
  await terminal.click();
  await expect(terminal.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
  await page.keyboard.type("a");
  await page.keyboard.press("Enter");
  await expect.poll(screen).toContain("KEYS[610d]");
  if (coreB.monitor && coreA.monitor && before) {
    const after = await readProbe(coreB.monitor);
    expect(after).toMatchObject({ pid: before.pid, keys: "610d" });
    expect((await readProbe(coreA.monitor)).keys).toBe("");
    console.log("中继接管落到的探针", { pid: after.pid, keys: after.keys });
  }
  expect(await hostDaemonPids(app)).toEqual([hostDaemonBefore]);

  // Restart app: choice is saved in the state directory and still lists only core-b.
  await app.close();
  app = await launchDesktop(root, site.service.origin);
  window = await app.firstWindow({ timeout: 10_000 });
  await expect(terminalLink(window, "core-b")).toBeVisible();
  await expect(terminalLink(window, "core-a")).toHaveCount(0);
  await window.goto(`${workbench}?settings=general`);
  await expect(window.getByRole("region", { name: "Local core" })).toContainText("core-b");
  await window.goto(workbench);

  // Stopping selected core enters "Can't reach local core" and allows switching to core-a.
  await window.clock.install();
  await coreB.stop();
  cores.splice(cores.indexOf(coreB), 1);
  await window.reload();
  await expect(window.getByRole("status").filter({ hasText: /^Reconnecting…$/ })).toHaveCount(1, {
    timeout: 20_000,
  });
  await window.clock.fastForward(30_000);
  const lost = window.getByRole("region", { name: "Can't reach local core" });
  await expect(lost.getByRole("alert")).toContainText("core-b.sock is not responding");
  await expect(terminalLink(window, "core-a")).toHaveCount(0);
  await lost.getByRole("button", { name: "Use another socket" }).click();
  await window
    .getByRole("dialog", { name: "Choose core" })
    .getByRole("listitem", { name: "core-a" })
    .getByRole("button", { name: "Use" })
    .click();
  await expect(terminalLink(window, "core-a")).toBeVisible();
});
