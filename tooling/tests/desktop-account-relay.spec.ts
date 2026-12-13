import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type ElectronApplication } from "@playwright/test";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { launchDesktop, signInDesktop } from "./desktop-fixture.ts";
import { runHostDaemon } from "./host-daemon-fixture.ts";

// SIGO-158 review S1: After desktop sign-in, the account is linked via the Host daemon API (same implementation
// as the local page and `sigo login`), instead of having the main process write the environment link directly and
// send a host message to reconnect the managed subprocess to the relay. So in both modes where desktop does not
// host Host daemon, Host daemon serving this computer still connects to the relay immediately after linking:
// - CLI Host daemon already running (desktop is in external mode);
// - `pnpm dev:desktop` (dev mode does not host Host daemon and loads from the dev server; simulated here using CLI Host daemon's local page).
// Observation point is "My computers" from the account service: `online` reflects the actual relay connection, not a desktop-side calculation.

let site: AccountSite | undefined;
let root: string | undefined;
let app: ElectronApplication | undefined;
let cli: ReturnType<typeof runHostDaemon> | undefined;

test.afterEach(async () => {
  await app?.close();
  await cli?.stop();
  await site?.dispose();
  if (root) rmSync(root, { recursive: true, force: true });
  app = undefined;
  cli = undefined;
  site = undefined;
  root = undefined;
});

/** Same isolated directories as the desktop fixture: CLI Host daemon and desktop share one state directory. */
function cliEnv(root: string, service: URL): NodeJS.ProcessEnv {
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
    SIGO_SERVICE_ORIGIN: service.origin,
  };
}

/** Read this computer from "My computers" via the host bridge in the renderer; undefined if signed out or not yet linked. */
async function selfEnvironment(app: ElectronApplication) {
  const [window] = app.windows();
  if (!window) return undefined;
  const listed = (await window.evaluate(() =>
    Reflect.get(globalThis, "desktopWorkbench").environments(),
  )) as { environments: { self: boolean; online: boolean }[] } | undefined;
  return listed?.environments.find((environment) => environment.self);
}

async function startCli() {
  root = mkdtempSync("/tmp/hbar-");
  const github = fakeGitHub();
  site = await startAccountSite({ github });
  cli = runHostDaemon(cliEnv(root, site.service.origin));
  const origin = await cli.origin;
  return { root, github, site, origin };
}

for (const mode of ["external", "dev"] as const) {
  test(`desktop without managed Host daemon (${mode === "external" ? "CLI running first" : "pnpm dev:desktop"}) links account on sign-in and connects Host daemon to relay immediately @desktop`, async () => {
    test.skip(
      process.env.SIGO_TEST_DESKTOP !== "1",
      "Requires a graphical session able to run Electron.",
    );
    test.setTimeout(120_000);
    const { root, github, site, origin } = await startCli();
    app = await launchDesktop(root, site.service.origin, {
      ...(mode === "dev" && {
        env: { SIGO_DEV_WEB_ORIGIN: origin, SIGO_DEV_USER_DATA: join(root, "desktop") },
      }),
    });
    const window = await app.firstWindow({ timeout: 10_000 });
    await window.goto(new URL("/?settings=account", window.url()).href);
    const account = window.getByRole("region", { name: "Account" });
    await expect(account.getByRole("button", { name: "Sign in" })).toBeVisible({
      timeout: 20_000,
    });

    await signInDesktop(app, window, site.service, github);
    await expect(account).toContainText("Ada Lovelace");
    await expect(account.getByRole("alert")).toHaveCount(0);
    // Connect on link: do not wait for CLI Host daemon restart or its reconnect cycle.
    await expect
      .poll(async () => (await selfEnvironment(app!))?.online, { timeout: 15_000 })
      .toBe(true);
  });
}
