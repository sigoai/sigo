import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type ElectronApplication, type Page } from "@playwright/test";

import { findServingHostDaemon } from "../../apps/desktop/src/host-daemon-client.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { launchDesktop, signInDesktop } from "./desktop-fixture.ts";
import { isProtoTestBackend } from "./proto-backend/switch.ts";

// "Start Sigo in the background at login" in General settings (SIGO-65): follows account state when untouched (on at sign-in, off at sign-out),
// respects manual overrides afterwards, and runs only Host daemon in the background on login launch without opening a window.
// Read back via Electron's getLoginItemSettings() (fixture stubs system login items in memory without changing the host); on Linux, desktop
// writes an XDG autostart entry (fixture points XDG_CONFIG_HOME to an isolated dir), read back by file existence.

let site: AccountSite | undefined;
let root: string | undefined;
let app: ElectronApplication | undefined;

test.afterEach(async () => {
  await app?.close();
  await site?.dispose();
  if (root) rmSync(root, { recursive: true, force: true });
  app = undefined;
  site = undefined;
  root = undefined;
});

const workbench = "sigo-local://workbench/";

function openAtLogin(electron: ElectronApplication) {
  if (process.platform === "linux")
    return Promise.resolve(existsSync(join(root ?? "", "autostart", "sigo.desktop")));
  return electron.evaluate(
    ({ app: electronApp }) => electronApp.getLoginItemSettings().openAtLogin,
  );
}

async function signOut(window: Page) {
  await window.goto(`${workbench}?settings=account`);
  const account = window.getByRole("region", { name: "Account" });
  await account.getByRole("button", { name: "Sign out" }).click();
  await expect(account.getByRole("button", { name: "Sign in" })).toBeVisible();
}

test("start at login follows account state by default (on at sign-in, off at sign-out) and respects manual overrides thereafter @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires a graphical session able to run Electron.",
  );
  test.setTimeout(90_000);
  root = mkdtempSync("/tmp/hbdl-");
  const github = fakeGitHub();
  site = await startAccountSite({ github });
  const { service } = site;

  app = await launchDesktop(root, service.origin);
  const window = await app.firstWindow({ timeout: 10_000 });
  const electron = app;
  expect(await openAtLogin(electron)).toBe(false);

  // Enabled by default after sign-in; General settings switch reflects the same value.
  await signInDesktop(electron, window, service, github);
  await expect(window.getByRole("region", { name: "Account" })).toContainText("Ada Lovelace");
  await expect.poll(() => openAtLogin(electron)).toBe(true);
  await window.goto(`${workbench}?settings=general`);
  const loginSwitch = window.getByRole("switch", { name: "Start Sigo in the background at login" });
  await expect(loginSwitch).toBeChecked();

  // Disabled by default after sign-out.
  await signOut(window);
  await expect.poll(() => openAtLogin(electron)).toBe(false);

  // Re-enables on sign-in again; once manually disabled, remains off after sign-out and sign-in.
  await window.goto(workbench);
  await signInDesktop(electron, window, service, github);
  await expect.poll(() => openAtLogin(electron)).toBe(true);
  await window.goto(`${workbench}?settings=general`);
  await loginSwitch.click();
  await expect(loginSwitch).not.toBeChecked();
  await expect.poll(() => openAtLogin(electron)).toBe(false);
  await signOut(window);
  await window.goto(workbench);
  await signInDesktop(electron, window, service, github);
  await expect(window.getByRole("region", { name: "Account" })).toContainText("Ada Lovelace");
  expect(await openAtLogin(electron)).toBe(false);

  // After manually turning on and signing out, stays enabled.
  await window.goto(`${workbench}?settings=general`);
  await loginSwitch.click();
  await expect(loginSwitch).toBeChecked();
  await expect.poll(() => openAtLogin(electron)).toBe(true);
  await signOut(window);
  expect(await openAtLogin(electron)).toBe(true);

  // Renderer sends a non-boolean value: main process returns a stable error without leaking validation details over IPC, and login item stays unchanged.
  const rejected = await window.evaluate(() =>
    Reflect.get(window, "desktopWorkbench")
      .loginItem.set("yes")
      .then(
        () => "accepted",
        (error: unknown) => String(error),
      ),
  );
  expect(rejected).toContain("Invalid login item setting.");
  expect(rejected).not.toMatch(/expected|invalid_type|ZodError/);
  expect(await openAtLogin(electron)).toBe(true);
});

test("start at login runs Host daemon in the background without opening a window until Dock activation @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires a graphical session able to run Electron.",
  );
  test.setTimeout(60_000);
  root = mkdtempSync("/tmp/hbdl-");
  site = await startAccountSite({ github: fakeGitHub() });

  // Login-item launch passes --hidden (Windows and Linux login item args; macOS also checks wasOpenedAtLogin).
  app = await launchDesktop(root, site.service.origin, { args: ["--hidden"] });
  const electron = app;
  // Main process registers activate and decides whether to open a window in the same tick: listener presence indicates startup finished.
  await expect
    .poll(
      () => electron.evaluate(({ app: electronApp }) => electronApp.listenerCount("activate") > 0),
      { timeout: 15_000 },
    )
    .toBe(true);
  if (isProtoTestBackend()) {
    await expect
      .poll(
        async () =>
          (
            await findServingHostDaemon(
              join(root!, "state"),
              AbortSignal.timeout(1_500),
              undefined,
              "proto",
            ).catch(() => undefined)
          )?.host,
        { timeout: 15_000 },
      )
      .toBe("desktop");
  } else {
    await expect
      .poll(() =>
        electron.evaluate(({ app: electronApp }) =>
          electronApp
            .getAppMetrics()
            .some((metric) => metric.type === "Utility" && metric.name === "Sigo Host daemon"),
        ),
      )
      .toBe(true);
  }
  expect(electron.windows()).toHaveLength(0);
  expect(await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(
    0,
  );

  await electron.evaluate(({ app: electronApp }) => {
    electronApp.emit("activate");
  });
  const window = await electron.firstWindow({ timeout: 10_000 });
  await expect(
    window.getByLabel("Footer").getByRole("link", { name: /Account and devices/ }),
  ).toBeVisible();
});
