import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

import { expect, test, type ElectronApplication, type Page } from "@playwright/test";

import { findServingHostDaemon } from "../../apps/desktop/src/host-daemon-client.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { routeGitHub, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { captureScreen, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchDesktop, trayStatus } from "./desktop-fixture.ts";
import { runHostDaemon, runHostDaemonToExit, runLogin, runStatus } from "./host-daemon-fixture.ts";

// SIGO-164: One Environment service per computer (ADR-0014), supporting both CLI and desktop launches.
// - CLI launched first: desktop does not spawn a second Host daemon; it connects to the CLI one via local credentials,
//   and the workbench observes and sends input as usual; the tray and Settings -> General show
//   "Computer service running via CLI"; Web "My computers" stays online (single relay connection, no mutual kick).
//   After CLI stops, desktop takes over hosting, panes reconnect to the same terminal, input reaches the probe, and Web stays online.
// - Desktop launched first: CLI exits with an error, and `sigo status` reports Desktop app as the holder.

let site: AccountSite | undefined;
let root: string | undefined;
let app: ElectronApplication | undefined;
let cli: ReturnType<typeof runHostDaemon> | undefined;
let login: ReturnType<typeof runLogin> | undefined;
let core: Awaited<ReturnType<typeof startCore>> | undefined;

test.afterEach(async () => {
  login?.stop();
  await cli?.stop();
  await app?.close();
  await core?.stop();
  await site?.dispose();
  if (root) rmSync(root, { recursive: true, force: true });
  login = undefined;
  cli = undefined;
  app = undefined;
  core = undefined;
  site = undefined;
  root = undefined;
});

/** Host daemon process managed by the Desktop main process (Rust daemon in proto mode). */
async function hostDaemonPids(_electron: ElectronApplication): Promise<number[]> {
  if (!root) return [];
  const holder = await findServingHostDaemon(join(root, "state"), AbortSignal.timeout(1_500)).catch(
    () => undefined,
  );
  return holder?.host === "desktop" ? [holder.pid] : [];
}

/** Number of utility process forks made by the main process so far (recorded by the tray probe). */
function utilityForks(electron: ElectronApplication) {
  return electron.evaluate(() => Reflect.get(globalThis, "sigoUtilityForks") as number);
}

/** Same isolated directories as the desktop fixture: CLI Host daemon and desktop share one state directory and core scan directory. */
function cliEnv(root: string, service?: URL): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOME: root,
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
    SIGO_STATE_DIR: join(root, "state"),
    SIGO_PORT: "0",
    ...(service && { SIGO_SERVICE_ORIGIN: service.origin }),
  };
}

async function expectOnline(page: Page) {
  const row = page.getByRole("list", { name: "Computers" }).getByRole("listitem");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(hostname());
  await expect(row).toContainText(/Online · \d+ ms/, { timeout: 20_000 });
}

/** Read directory from the desktop window via protocol and build the probe terminal path (local environment id + core id). */
async function probePath(window: Page) {
  let path: string | undefined;
  await expect(async () => {
    const directory = (await window.evaluate(async () => {
      const response = await fetch("/api/terminals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      return response.json();
    })) as { environmentId: string; cores: { coreId: string; terminals: { address: string }[] }[] };
    const found = directory.cores.find(({ terminals }) =>
      terminals.some(({ address }) => address === "t7"),
    );
    expect(found).toBeDefined();
    path = `/computers/${directory.environmentId}/terminals/${found!.coreId}/t7`;
  }).toPass({ timeout: 20_000 });
  return path!;
}

test("CLI Host daemon running first: desktop connects to it, then takes over hosting after CLI exits @desktop", async ({
  page,
}) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "需要可运行 Electron 的图形会话。");
  test.setTimeout(180_000);
  root = mkdtempSync("/tmp/hbdb-");
  // Place the probe terminal under `$XDG_RUNTIME_DIR/herdr-core/`, which both desktop and CLI scan.
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  core = await startCore(join(root, "core"), "cli-probe", join(root, "herdr-core", "default.sock"));
  await seedSinglePaneSpace(core.socketPath);
  const github = fakeGitHub();
  site = await startAccountSite({ github });
  const env = cliEnv(root, site.service.origin);

  // Link the CLI to the account and start the daemon; this computer appears online in Web "My computers".
  await routeGitHub(page, github);
  login = runLogin(env);
  await page.goto((await login.verification).href);
  await page.getByRole("button", { name: "Continue with GitHub" }).click();
  await page.getByRole("button", { name: "Confirm sign-in" }).click();
  const linked = await login.exit;
  expect(linked.code, linked.output).toBe(0);
  cli = runHostDaemon(env);
  await cli.origin;
  await page.getByRole("link", { name: "View my computers" }).click();
  await expectOnline(page);

  // Launch desktop (same state directory): verify via local credentials that CLI Host daemon is serving, do not fork to compete for the lock;
  // workbench opens the probe terminal through it and input reaches the probe.
  app = await launchDesktop(root, site.service.origin);
  const window = await app.firstWindow({ timeout: 10_000 });
  const path = await probePath(window);
  expect(await utilityForks(app)).toBe(0);
  await window.evaluate((target) => {
    history.pushState(null, "", target);
    dispatchEvent(new PopStateEvent("popstate"));
  }, path);
  const terminal = window.getByRole("region", { name: "Terminal screen" });
  const screen = await captureScreen(window);
  await expect.poll(() => screen(), { timeout: 20_000 }).toContain("KEYS[]");
  await terminal.press("Enter");
  await window.keyboard.type("A");
  await expect.poll(() => screen()).toContain("KEYS[41]");
  const beforeHandoff = await core.probe();
  expect(beforeHandoff.keys).toBe("41");

  // Tray and Settings -> General show Computer service running via CLI with its PID.
  await expect.poll(() => trayStatus(app!)).toBe("Computer service running via CLI");
  await window.evaluate(() => Reflect.set(globalThis, "sigoCliMarker", true));
  const settings = window.getByRole("link", { name: "Settings", exact: true });
  await expect(settings).toBeVisible();
  const settingsHref = await settings.getAttribute("href");
  if (!settingsHref) throw new Error("The Settings link has no destination.");
  await window.evaluate((target) => {
    history.pushState(null, "", target);
    dispatchEvent(new PopStateEvent("popstate"));
  }, settingsHref);
  const hosting = window.getByRole("region", { name: "This computer" });
  await expect(hosting).toContainText("Computer service is running from the CLI");
  await expect(hosting).toContainText(`PID ${cli.pid}`);

  // Single Host daemon throughout: desktop never forks a host, lock stays with CLI.
  for (let sample = 0; sample < 3; sample++) {
    expect(await hostDaemonPids(app)).toEqual([]);
    expect(await utilityForks(app)).toBe(0);
    expect(runStatus(env).output).toContain(`Computer service is running: CLI (PID ${cli.pid},`);
    await page.reload();
    await expectOnline(page);
    await page.waitForTimeout(1_000);
  }

  // Return to terminal, stop CLI: desktop takes over hosting and reconnects without reload.
  await window.goBack();
  await expect(window.getByRole("region", { name: "Terminal screen" })).toBeVisible();
  await cli.stop();
  cli = undefined;
  await expect.poll(() => hostDaemonPids(app!), { timeout: 15_000 }).toHaveLength(1);
  const [desktopHostDaemon] = await hostDaemonPids(app);
  await expect
    .poll(() => runStatus(env).output, { timeout: 15_000 })
    .toContain(`Computer service is running: Desktop app (PID ${desktopHostDaemon},`);
  await expect.poll(() => screen(), { timeout: 20_000 }).toContain("KEYS[41]");
  if ((await terminal.getAttribute("data-terminal-input-active")) !== "true")
    await terminal.press("Enter");
  await window.keyboard.type("B");
  await expect.poll(() => screen()).toContain("KEYS[4142]");
  const afterHandoff = await core.probe();
  expect(afterHandoff.keys).toBe("4142");
  expect(afterHandoff.pid).toBe(beforeHandoff.pid);
  expect(await window.evaluate(() => Reflect.get(globalThis, "sigoCliMarker"))).toBe(true);
  expect(new URL(window.url()).pathname).toBe(path.split("/terminals/")[0]);
  await expect(window.getByRole("region", { name: "Can't reach local core" })).toHaveCount(0);
  await expect
    .poll(() => trayStatus(app!), { timeout: 15_000 })
    .not.toBe("Computer service running via CLI");
  await expect(async () => {
    await page.reload();
    await expectOnline(page);
  }).toPass({ timeout: 30_000 });
});

test("Desktop hosts Host daemon first: CLI exits with error and sigo status reports Desktop app holder @desktop", async () => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "需要可运行 Electron 的图形会话。");
  test.setTimeout(60_000);
  root = mkdtempSync("/tmp/hbdb-");
  // No account service needed: pass an unreachable origin so desktop still hosts Host daemon.
  app = await launchDesktop(root, new URL("http://127.0.0.1:9"));
  const window = await app.firstWindow({ timeout: 10_000 });
  await window.getByRole("link", { name: "Settings" }).click();
  await expect(window.getByRole("region", { name: "This computer" })).toContainText(
    "Computer service is running",
  );
  const [desktopHostDaemon] = await hostDaemonPids(app);
  expect(desktopHostDaemon).toBeDefined();

  const env = cliEnv(root);
  const second = runHostDaemonToExit(env);
  expect(second.code).not.toBe(0);
  expect(second.output).toContain(
    `Computer service is already running on this computer: Desktop app (PID ${desktopHostDaemon},`,
  );
  expect(runStatus(env).output).toContain(
    `Computer service is running: Desktop app (PID ${desktopHostDaemon},`,
  );
  // After CLI is blocked, desktop hosting remains unaffected.
  expect(await hostDaemonPids(app)).toEqual([desktopHostDaemon]);
});
