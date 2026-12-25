import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { startCore, waitForProcessesExit } from "./core-fixture.ts";
import {
  AutomationRpcError,
  ensureAutomationAppBinary,
  ensureReleaseAppBinary,
  launchNativeDesktop,
  type NativeDesktopSession,
} from "./desktop-native-fixture.ts";

// Native NSH Desktop automation seam smoke spec (ADR-0087 section 7, SIGO-1046).
// Drives the packaged Apple Silicon macOS app over its test-only Unix socket endpoint and proves
// release builds strip the automation endpoint completely.

test.describe("native NSH desktop automation seam @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let session: NativeDesktopSession | undefined;

  test.afterEach(async () => {
    if (session) {
      await session.close();
      session = undefined;
    }
    if (root) {
      rmSync(root, { recursive: true, force: true });
      root = undefined;
    }
  });

  test("launches packaged automation app, drives typed intents & hooks, and shuts down cleanly", async () => {
    // Use /tmp so isolated herdr-core Unix socket paths stay under macOS's 103-byte sun_path limit.
    root = mkdtempSync("/tmp/sigo-sm-");
    const core = process.env.SIGO_TEST_HC
      ? await startCore(join(root, "core"), "native-smoke")
      : undefined;
    try {
      session = await launchNativeDesktop(root, {
        ...(core && { coreSocket: core.socketPath }),
        serviceOrigin: "http://127.0.0.1:1",
      });

      const health = await session.client.health();
      expect(health.protocol).toBe("sigo.automation.v1");
      expect(health.pid).toBe(session.pid);
      expect(health.runtimeReady).toBe(true);
      // Test apps stay off the screen and out of the Dock unless SIGO_TEST_SHOW_WINDOWS=1 asks.
      const args = ["info", "-only", "ApplicationType", String(session.pid)];
      expect(execFileSync("lsappinfo", args, { encoding: "utf8" })).toContain(
        process.env.SIGO_TEST_SHOW_WINDOWS === "1" ? '"Foreground"' : '"BackgroundOnly"',
      );
      expect(health.capabilities).toEqual(
        expect.arrayContaining([
          "workbench.snapshot",
          "workbench.dispatchIntent",
          "pane.gridText",
          "webview.eval",
          "test.keychain",
          "test.externalUrls",
          "test.deepLink",
          "test.loginItem",
          "test.tray",
          "test.motion",
          "app.quit",
        ]),
      );

      // Initial snapshot reflects isolated test launch defaults.
      const initial = await session.client.snapshot();
      expect(initial.windowTitle).toBe("Sigo");
      expect(initial.statusLabel).toBe("Workbench ready");
      expect(initial.reducedMotion).toBe(true);
      expect(initial.runtimeReady).toBe(true);
      expect(initial.automationActive).toBe(true);

      // Typed intents mutate Rust state and advance snapshot revision.
      const afterLabel = await session.client.dispatchIntent({
        type: "setStatusLabel",
        label: "Observing",
      });
      expect(afterLabel.statusLabel).toBe("Observing");
      expect(afterLabel.revision).toBeGreaterThan(initial.revision);

      // External URL validation rejects file:// and captures https://.
      await expect(
        session.client.dispatchIntent({ type: "openExternal", url: "file:///etc/passwd" }),
      ).rejects.toBeInstanceOf(AutomationRpcError);

      await session.client.dispatchIntent({
        type: "openExternal",
        url: "https://sigo.sh/docs",
      });
      expect(await session.client.externalUrls()).toEqual(["https://sigo.sh/docs"]);

      // Isolated test keychain persists only to the temp file, never macOS Keychain.
      await session.client.keychainSet("account-bearer", "tok_smoke_test");
      expect(await session.client.keychainGet("account-bearer")).toBe("tok_smoke_test");
      expect(readFileSync(session.keychainFile, "utf8")).toContain("tok_smoke_test");
      expect(await session.client.keychainDelete("account-bearer")).toBe(true);
      expect(await session.client.keychainGet("account-bearer")).toBeNull();

      // Login-item, tray probe, and reduced motion hooks.
      expect(await session.client.loginItem()).toBe(false);
      expect(await session.client.setLoginItem(true)).toBe(true);
      expect(await session.client.setReducedMotion(false)).toBe(false);

      const tray = await session.client.traySnapshot();
      expect(tray.labels).toEqual(["Open Sigo", "New agent", "Quit Sigo"]);
      const afterTray = await session.client.clickTray("open-sigo");
      expect(afterTray.statusLabel).toBe("Tray action: open-sigo");

      // Pane grid returns a structured error for an unmounted pane, while the demand-allocated
      // Web surface stays cold until first open and then evaluates JS via the automation seam.
      await expect(session.client.paneGridText("pane-1")).rejects.toMatchObject({
        data: { code: "pane_not_found" },
      });
      expect(await session.client.webviewState()).toMatchObject({
        host: { kind: "dormant" },
      });
      await session.client.webviewOpenTab({ route: "/", title: "Sigo" });
      await expect
        .poll(async () => {
          const state = await session!.client.webviewState();
          return state.host.kind === "ready";
        })
        .toBe(true);
      const webEval = await session.client.evalWebSurface("typeof document.title");
      expect(webEval.value).toBe("string");

      const navigation = await session.client.injectWorkbenchDeepLink("sigo://open");
      expect(navigation.workbenchTarget).toEqual({ kind: "open" });

      // Clean shutdown via automation app.quit.
      await session.close();
      session = undefined;
    } finally {
      if (core) await core.stop();
    }
  });

  test("a build without a state directory of its own refuses the one of the installed Sigo", () => {
    root = mkdtempSync(join(tmpdir(), "sigo-native-refusal-"));
    const run = spawnSync(ensureAutomationAppBinary(), [], {
      cwd: root,
      env: { HOME: root, PATH: process.env.PATH ?? "", SIGO_AUTOMATION_HEADLESS: "1" },
      encoding: "utf8",
      timeout: 10_000,
      killSignal: "SIGKILL",
    });
    expect(run.status, run.stderr).toBe(1);
    expect(run.stderr).toContain("ERROR This is a development build of Sigo.");
    expect(run.stderr).toContain("SIGO_STATE_DIR");
    expect(existsSync(join(root, ".sigo-host"))).toBe(false);
  });

  test("release packaged app strips the automation endpoint symbols and ignores SIGO_AUTOMATION_SOCKET", async () => {
    test.setTimeout(180_000);
    const releaseBinary = ensureReleaseAppBinary();
    const binaryBytes = readFileSync(releaseBinary);

    // Neither the protocol marker nor dev/automation override env vars exist in release binaries.
    expect(binaryBytes.includes(Buffer.from("sigo.automation.v1"))).toBe(false);
    expect(binaryBytes.includes(Buffer.from("SIGO_AUTOMATION_SOCKET"))).toBe(false);
    expect(binaryBytes.includes(Buffer.from("SIGO_AUTOMATION_HEADLESS"))).toBe(false);
    expect(binaryBytes.includes(Buffer.from("SIGO_DEV_LAUNCH"))).toBe(false);
    expect(binaryBytes.includes(Buffer.from("SIGO_WEB_INSPECTABLE"))).toBe(false);

    // Launching the release binary with SIGO_AUTOMATION_SOCKET set must not bind the socket.
    root = mkdtempSync(join(tmpdir(), "sigo-native-release-"));
    const socketPath = join(root, "automation.sock");
    const child = spawn(releaseBinary, [], {
      cwd: root,
      env: {
        HOME: root,
        PATH: process.env.PATH ?? "",
        SIGO_STATE_DIR: join(root, "state"),
        SIGO_AUTOMATION_SOCKET: socketPath,
      },
      stdio: "ignore",
    });
    const pid = child.pid;
    expect(pid).toBeDefined();
    try {
      await new Promise((r) => setTimeout(r, 1_500));
      expect(existsSync(socketPath)).toBe(false);
    } finally {
      child.kill("SIGTERM");
      if (pid !== undefined) {
        try {
          await waitForProcessesExit([pid], "release desktop SIGTERM");
        } catch {
          child.kill("SIGKILL");
          await waitForProcessesExit([pid], "release desktop SIGKILL");
        }
      }
    }
  });
});
