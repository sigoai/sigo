import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { expect, test, type ElectronApplication } from "@playwright/test";
import { z } from "zod";

import { computerServicePreferences } from "../../apps/desktop/src/computer-service.ts";
import { findServingHostDaemon } from "../../apps/desktop/src/host-daemon-client.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { startCore, waitForProcessesExit } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { requestWorkbenchApi } from "./desktop-daemon-client.ts";
import { clickTray, launchDesktop, trayLabels } from "./desktop-fixture.ts";
import { compiledSigo, runSigoCapture } from "./host-daemon-fixture.ts";

const serviceState = z.object({
  type: z.literal("daemon_service"),
  label: z.string().regex(/^sh\.sigo\.host\.[a-f\d]{24}\.[a-f\d]{24}$/),
  installed: z.boolean(),
  state: z.string(),
  pid: z.number().nullable(),
});

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function writeFixtureLaunchAgent(options: {
  label: string;
  definition: string;
  executable: string;
  logFile: string;
  environment: Record<string, string>;
}): void {
  mkdirSync(dirname(options.definition), { recursive: true, mode: 0o700 });
  mkdirSync(dirname(options.logFile), { recursive: true, mode: 0o700 });
  const envXml = Object.entries(options.environment)
    .map(
      ([key, value]) =>
        `    <key>${escapeXml(key)}</key>\n    <string>${escapeXml(value)}</string>`,
    )
    .join("\n");
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(options.label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(options.executable)}</string>
    <string>daemon</string>
    <string>run</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${envXml}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>StandardOutPath</key>
  <string>${escapeXml(options.logFile)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(options.logFile)}</string>
</dict>
</plist>
`;
  writeFileSync(options.definition, plist, { mode: 0o600 });
}

function runLaunchctl(args: string[]): void {
  try {
    execFileSync("/bin/launchctl", args, { stdio: "pipe", timeout: 10_000 });
  } catch {
    // Ignore already-booted-out or non-loaded labels during cleanup.
  }
}

/** Match the board's content width when capturing the responsive standalone settings. */
async function sizeOfflineCapture(app: ElectronApplication) {
  if (!process.env.SIGO_DESIGN_SHOTS) return;
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.setContentSize(695, 700),
  );
}

test("managed Desktop quit, Go offline, and Remove Sigo have separate service effects @desktop", async () => {
  test.skip(
    process.platform !== "darwin" ||
      !process.env.SIGO_TEST_HC ||
      process.env.SIGO_TEST_USER_SERVICES !== "1",
    "Requires a launchd GUI session, an isolated core, and permission to run a temporary user service.",
  );
  test.setTimeout(150_000);
  const root = mkdtempSync("/tmp/sg-computer-");
  const stateDirectory = join(root, "state");
  const runtime = join(root, ".sigo", "runtime");
  const executable = join(runtime, "versions", "fixture", "sigo");
  const logFile = join(stateDirectory, "logs", "fixture.log");
  let site: AccountSite | undefined;
  const env = {
    HOME: root,
    PATH: process.env.PATH,
    SIGO_STATE_DIR: stateDirectory,
    SIGO_SERVICE_ORIGIN: "",
    SIGO_DESKTOP_DAEMON_MODE: "external",
  };
  const status = () => {
    const result = runSigoCapture(env, ["daemon", "status", "--json"]);
    expect(result.code, result.output).toBe(0);
    return serviceState.parse(JSON.parse(result.stdout));
  };
  const launch = () => launchDesktop(root, site?.service.origin, { env, launchTimeoutMs: 30_000 });
  let app: ElectronApplication | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let cleanup: (() => Promise<void>) | undefined;
  try {
    core = await startCore(join(root, "core"), "service-probe");
    site = await startAccountSite();
    env.SIGO_SERVICE_ORIGIN = site.service.origin.origin;
    mkdirSync(dirname(executable), { recursive: true, mode: 0o700 });
    symlinkSync(compiledSigo(), executable);
    symlinkSync("versions/fixture", join(runtime, "current"));
    const { label } = status();
    const definition = join(root, "Library", "LaunchAgents", `${label}.plist`);
    const domain = `gui/${process.getuid?.() ?? 0}`;
    cleanup = async () => {
      runLaunchctl(["bootout", `${domain}/${label}`]);
      rmSync(definition, { force: true });
    };
    // Install the exact compiled executable under a unique fixture label without requiring a release signature.
    writeFixtureLaunchAgent({
      label,
      definition,
      executable: compiledSigo(),
      logFile,
      environment: {
        HOME: root,
        HC_SOCKET: core.socketPath,
        SIGO_STATE_DIR: stateDirectory,
        SIGO_SERVICE_ORIGIN: env.SIGO_SERVICE_ORIGIN,
        SIGO_DAEMON_MANAGED: "1",
      },
    });
    execFileSync("/bin/launchctl", ["bootstrap", domain, definition], {
      stdio: "pipe",
      timeout: 15_000,
    });
    execFileSync("/bin/launchctl", ["kickstart", "-k", `${domain}/${label}`], {
      stdio: "pipe",
      timeout: 15_000,
    });
    await expect.poll(() => status().state).toBe("running");
    const firstPid = status().pid;
    if (!firstPid) throw new Error("The fixture service did not report a PID.");
    await expect
      .poll(
        async () =>
          (
            await findServingHostDaemon(stateDirectory, AbortSignal.timeout(1_500)).catch(
              () => undefined,
            )
          )?.pid,
        { timeout: 30_000 },
      )
      .toBe(firstPid);

    app = await launch();
    await expect.poll(() => trayLabels(app!)).toContain("Go offline");
    const firstPage = await app.firstWindow();
    await firstPage.waitForURL("sigo-local://workbench/**");
    await firstPage.emulateMedia({ colorScheme: "dark" });
    await firstPage.goto("sigo-local://workbench/?settings=general");
    const firstSettings = firstPage.getByRole("region", { name: "This computer" });
    await expect(firstSettings.getByRole("button", { name: "Go offline" })).toBeVisible();
    await recordDesignShot(firstSettings, {
      board: "DeskComputerService",
      state: { state: "running" },
      theme: "dark",
    });

    await app.close();
    app = undefined;
    expect(status()).toMatchObject({ state: "running", pid: firstPid });

    app = await launch();
    await expect.poll(() => trayLabels(app!)).toContain("Go offline");
    await clickTray(app, "Go offline");
    await expect.poll(() => trayLabels(app!)).toContain("Offline");
    expect(status()).toMatchObject({ state: "stopped", installed: true, pid: null });
    await waitForProcessesExit([firstPid], "offline computer service");
    await app.close();
    app = undefined;

    app = await launch();
    await expect.poll(() => trayLabels(app!)).toContain("Go online");
    expect(status()).toMatchObject({ state: "stopped", installed: true });
    const offlinePage = await app.firstWindow();
    await offlinePage.waitForURL("sigo-local://workbench/**");
    await offlinePage.goto("sigo-local://workbench/?settings=general");
    const offlineSettings = offlinePage.getByRole("region", { name: "This computer" });
    await expect(offlineSettings).toContainText("Computer offline");
    expect((await requestWorkbenchApi(offlinePage, "/api/layout")).status).toBe(404);
    await offlinePage.getByRole("button", { name: "Remove Sigo..." }).click();
    const offlineDialog = offlinePage.getByRole("alertdialog", {
      name: "Remove Sigo from this computer?",
    });
    await expect(offlineDialog).toContainText("removes its system registration");
    await offlineDialog.getByRole("button", { name: "Cancel" }).click();
    await offlinePage.emulateMedia({ colorScheme: "dark" });
    await sizeOfflineCapture(app);
    await recordDesignShot(offlineSettings, {
      board: "DeskComputerService",
      state: { state: "offline" },
      theme: "dark",
    });
    await clickTray(app, "Go online");
    await expect.poll(() => trayLabels(app!)).toContain("Go offline");
    const restarted = status();
    expect(restarted.state).toBe("running");
    if (!restarted.pid) throw new Error("The restarted service did not report a PID.");
    const page = await app.firstWindow();
    await page.waitForURL("sigo-local://workbench/**");
    await page.goto("sigo-local://workbench/?settings=general");
    const settings = page.getByRole("region", { name: "This computer" });
    const startup = page.getByRole("switch", { name: "Start in the background at login" });
    await startup.click();
    await expect(startup).toBeChecked();
    await page.getByRole("button", { name: "Remove Sigo..." }).click();
    const dialog = page.getByRole("alertdialog", { name: "Remove Sigo from this computer?" });
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(status()).toMatchObject({ state: "running", pid: restarted.pid });
    await page.getByRole("button", { name: "Remove Sigo..." }).click();
    await dialog.getByRole("button", { name: "Remove Sigo", exact: true }).click();
    await expect(settings).toContainText("Computer service removed");
    await expect(startup).not.toBeChecked();
    await expect.poll(() => trayLabels(app!)).toContain("Computer service removed");
    expect(status()).toMatchObject({ state: "not_installed", installed: false, pid: null });
    expect(existsSync(definition)).toBe(false);
    await waitForProcessesExit([restarted.pid], "removed computer service");
  } catch (error) {
    if (existsSync(logFile)) {
      const details = readFileSync(logFile, "utf8")
        .split("\n")
        .filter((line) => /worker|failed|error|diagnostic|sqlite|socket/i.test(line))
        .filter((line) => !/https?:|credential|token|authorization/i.test(line))
        .slice(-30)
        .join("\n");
      await test.info().attach("service-startup", { body: details, contentType: "text/plain" });
    }
    try {
      const { label } = status();
      const launchd = execFileSync(
        "/bin/launchctl",
        ["print", `gui/${process.getuid?.()}/${label}`],
        {
          encoding: "utf8",
          timeout: 5_000,
        },
      );
      const statusLines = launchd
        .split("\n")
        .filter((line) => /^\s*(pid|state|runs|last exit code) = /.test(line));
      await test
        .info()
        .attach("launchd-state", { body: statusLines.join("\n"), contentType: "text/plain" });
    } catch {
      // The native manager can already have removed the service when an assertion fails.
    }
    throw error;
  } finally {
    try {
      await app?.close();
    } finally {
      try {
        await cleanup?.();
      } finally {
        try {
          await core?.stop();
        } finally {
          await site?.dispose();
        }
      }
      rmSync(root, { force: true, recursive: true });
    }
  }
});

test("a Desktop whose computer service never starts shows This computer instead of a blank window @desktop", async () => {
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sg-stalled-");
  let app: ElectronApplication | undefined;
  try {
    const runtime = join(root, ".sigo-host", "runtime", "current");
    mkdirSync(runtime, { recursive: true, mode: 0o700 });
    symlinkSync(compiledSigo(), join(runtime, "sigo"));
    // The service is meant to be online, but nothing serves the Local owner endpoint.
    app = await launchDesktop(root, undefined, {
      env: { SIGO_DESKTOP_DAEMON_MODE: "external", SIGO_SERVICE_ORIGIN: "http://127.0.0.1:1" },
      launchTimeoutMs: 30_000,
    });
    const page = await app.firstWindow();
    await expect(page).toHaveURL("sigo-local://workbench/?settings=general", { timeout: 30_000 });
    const settings = page.getByRole("region", { name: "This computer" });
    await expect(settings).toContainText("Computer service needs attention", { timeout: 30_000 });
    await expect(settings.getByRole("button", { name: "Go online" })).toBeEnabled();
    expect((await requestWorkbenchApi(page, "/api/layout")).status).toBe(404);
  } finally {
    await app?.close();
    rmSync(root, { force: true, recursive: true });
  }
});

test("an offline Desktop can reopen This computer without Local or Account services @desktop", async () => {
  const root = mkdtempSync("/tmp/sg-offline-");
  let app: ElectronApplication | undefined;
  try {
    const stateDirectory = join(root, "state");
    const runtime = join(root, ".sigo-host", "runtime", "current");
    mkdirSync(runtime, { recursive: true, mode: 0o700 });
    symlinkSync(compiledSigo(), join(runtime, "sigo"));
    const preferences = await computerServicePreferences(join(root, "desktop"), stateDirectory);
    preferences.persist("offline");
    app = await launchDesktop(root, undefined, {
      env: { SIGO_DESKTOP_DAEMON_MODE: "external", SIGO_SERVICE_ORIGIN: "http://127.0.0.1:1" },
      launchTimeoutMs: 30_000,
    });
    const page = await app.firstWindow();
    await expect(page).toHaveURL("sigo-local://workbench/?settings=general");
    const settings = page.getByRole("region", { name: "This computer" });
    await expect(settings).toContainText("Computer offline");
    expect((await requestWorkbenchApi(page, "/api/layout")).status).toBe(404);
    const remove = page.getByRole("button", { name: "Remove Sigo..." });
    await expect(remove).toBeVisible();
    await expect(remove).toBeEnabled();
    await remove.press("Enter");
    const confirmation = page.getByRole("alertdialog", { name: "Remove Sigo from this computer?" });
    await expect(confirmation).toContainText("removes its system registration");
    const cancel = confirmation.getByRole("button", { name: "Cancel" });
    await expect(cancel).toBeVisible();
    await expect(cancel).toBeEnabled();
    await cancel.press("Enter");
    await expect(confirmation).toHaveCount(0);
    await sizeOfflineCapture(app);
    for (const theme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await recordDesignShot(settings, {
        board: "DeskComputerService",
        state: { state: "offline" },
        theme,
      });
    }
  } finally {
    await app?.close();
    rmSync(root, { recursive: true, force: true });
  }
});
