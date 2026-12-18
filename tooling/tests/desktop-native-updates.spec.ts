import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import {
  AutomationRpcError,
  launchNativeDesktop,
  type NativeDesktopSession,
} from "./desktop-native-fixture.ts";
import {
  startNativeUpdateFeedServer,
  type NativeUpdateFeedServer,
} from "./desktop-native-updates-fixture.ts";

// Native NSH Desktop updater and signed minimum-version E2E suite (ADR-0087 section 7, SIGO-1051).
// Ports DP-121..DP-129 onto the packaged Apple Silicon NSH app + local signed HTTP feed fixture.

test.describe("native NSH desktop updates @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let session: NativeDesktopSession | undefined;
  let feed: NativeUpdateFeedServer | undefined;

  test.afterEach(async () => {
    if (session) {
      await session.close();
      session = undefined;
    }
    if (feed) {
      await feed.close();
      feed = undefined;
    }
    if (root) {
      rmSync(root, { recursive: true, force: true });
      root = undefined;
    }
  });

  function updateEnv(
    dataDir: string,
    server: NativeUpdateFeedServer,
    extra: Record<string, string> = {},
  ): Record<string, string> {
    return {
      SIGO_TEST_UPDATE_FEED_URL: server.feedUrl,
      SIGO_TEST_UPDATE_PUBLIC_KEY: server.publicKeyPin,
      SIGO_TEST_UPDATE_DATA_DIR: dataDir,
      SIGO_TEST_APP_VERSION: "0.1.0",
      ...extra,
    };
  }

  test("DP-121: update prompt dismissal persists with 0600 across restart, reappears for newer version, and syncs tray item", async () => {
    test.setTimeout(90_000);
    root = mkdtempSync(join(tmpdir(), "sigo-nsh-upd-dp121-"));
    const dataDir = join(root, "app-data");
    feed = await startNativeUpdateFeedServer({ version: "0.1.0", mode: "manual" });

    session = await launchNativeDesktop(root, { env: updateEnv(dataDir, feed) });
    await session.client.updaterCheck(false);
    await expect
      .poll(() => session!.client.updaterSnapshot())
      .toMatchObject({
        state: "upToDate",
        toastVisible: false,
      });
    expect((await session.client.traySnapshot()).labels).toEqual(["Open Sigo", "Quit Sigo"]);

    // Publish 0.2.0 and check: tray inserts Download Update right after Open Sigo and toast appears.
    feed.state.version = "0.2.0";
    await session.client.updaterCheck(true);
    await expect
      .poll(() => session!.client.updaterSnapshot())
      .toMatchObject({
        state: "available",
        availableVersion: "0.2.0",
        toastVisible: true,
        menuLabel: "Download Update (v0.2.0)...",
      });
    await expect
      .poll(async () => (await session!.client.traySnapshot()).labels)
      .toEqual(["Open Sigo", "Download Update (v0.2.0)", "Quit Sigo"]);

    // Clicking the tray update action opens the validated release URL.
    await session.client.clickTray("desktop-update-action");
    expect(await session.client.externalUrls()).toEqual([
      "https://github.com/sigoai/sigo/releases/tag/desktop-nsh-v0.2.0",
    ]);

    // Dismissing persists 0600 preferences in app data dir (not SIGO_STATE_DIR).
    const afterDismiss = await session.client.updaterDismiss();
    expect(afterDismiss.toastVisible).toBe(false);
    expect(afterDismiss.dismissedVersion).toBe("0.2.0");

    const prefsPath = join(dataDir, "update-preferences.json");
    expect(existsSync(prefsPath)).toBe(true);
    expect(statSync(prefsPath).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(prefsPath, "utf8"))).toEqual({
      autoCheck: true,
      dismissedVersion: "0.2.0",
    });

    // Restarting with the same app data keeps toast suppressed for 0.2.0 while tray keeps action.
    await session.close();
    session = await launchNativeDesktop(root, { env: updateEnv(dataDir, feed) });
    await session.client.updaterCheck(false);
    await expect
      .poll(() => session!.client.updaterSnapshot())
      .toMatchObject({
        state: "available",
        availableVersion: "0.2.0",
        toastVisible: false,
        dismissedVersion: "0.2.0",
      });
    expect((await session.client.traySnapshot()).labels).toEqual([
      "Open Sigo",
      "Download Update (v0.2.0)",
      "Quit Sigo",
    ]);

    // Bumping to 0.3.0 re-shows toast and updates tray label.
    feed.state.version = "0.3.0";
    await session.client.updaterCheck(true);
    await expect
      .poll(() => session!.client.updaterSnapshot())
      .toMatchObject({
        state: "available",
        availableVersion: "0.3.0",
        toastVisible: true,
      });
    expect((await session.client.traySnapshot()).labels).toEqual([
      "Open Sigo",
      "Download Update (v0.3.0)",
      "Quit Sigo",
    ]);
  });

  test("DP-122: signed minimum-version gate blocks non-dismissibly without toast duplication and rejects tampered or expired policies", async () => {
    test.setTimeout(90_000);
    root = mkdtempSync(join(tmpdir(), "sigo-nsh-upd-dp122-"));
    const dataDir = join(root, "app-data");
    feed = await startNativeUpdateFeedServer({
      version: "0.2.0",
      mode: "manual",
      minimumVersion: "0.2.0",
    });

    session = await launchNativeDesktop(root, { env: updateEnv(dataDir, feed) });
    await session.client.updaterCheck(true);
    await expect
      .poll(() => session!.client.updaterSnapshot())
      .toMatchObject({
        state: "minimumVersionRequired",
        minimumVersion: "0.2.0",
        bannerRequired: true,
        toastVisible: false,
        menuLabel: "Update Required (v0.2.0)...",
      });

    // Non-dismissible: dismiss attempt keeps bannerRequired=true.
    const afterDismiss = await session.client.updaterDismiss();
    expect(afterDismiss.bannerRequired).toBe(true);
    expect(afterDismiss.toastVisible).toBe(false);

    // Release notes & download actions open validated URLs.
    await session.client.updaterOpenReleaseNotes();
    await session.client.updaterOpenDownloadUrl();
    expect(await session.client.externalUrls()).toEqual([
      "https://github.com/sigoai/sigo/releases/tag/desktop-nsh-v0.2.0",
      "https://github.com/sigoai/sigo/releases/tag/desktop-nsh-v0.2.0",
    ]);

    // Tampered minimum-version signature fails closed.
    feed.state.tamperMinimumVersion = true;
    await session.client.updaterCheck(true);
    await expect
      .poll(() => session!.client.updaterSnapshot())
      .toMatchObject({
        state: "error",
        errorMessage: "Could not check for updates. Please try again.",
      });

    // Expired minimum-version policy fails closed.
    feed.state.tamperMinimumVersion = false;
    feed.state.expiredMinimumVersion = true;
    await session.client.updaterCheck(true);
    await expect
      .poll(() => session!.client.updaterSnapshot())
      .toMatchObject({
        state: "error",
        errorMessage: "Could not check for updates. Please try again.",
      });
  });

  async function verifySilentUpdateFlow(label: "idle" | "window-closed"): Promise<void> {
    root = mkdtempSync(join(tmpdir(), `sigo-nsh-upd-${label}-`));
    const dataDir = join(root, "app-data");
    feed = await startNativeUpdateFeedServer({ version: "0.2.0", mode: "auto" });

    session = await launchNativeDesktop(root, { env: updateEnv(dataDir, feed) });
    await session.client.updaterCheck(false);
    await expect
      .poll(() => session!.client.updaterSnapshot())
      .toMatchObject({
        state: "readyToRestart",
        availableVersion: "0.2.0",
        progressPercent: 100,
      });

    await session.client.updaterInstall(true);
    await session.close();
    session = undefined;

    // Relaunch on v0.2.0: announces updateComplete exactly once.
    session = await launchNativeDesktop(root, {
      env: updateEnv(dataDir, feed, { SIGO_TEST_APP_VERSION: "0.2.0" }),
    });
    const updatedSnap = await session.client.updaterSnapshot();
    expect(updatedSnap.state).toBe("updateComplete");
    expect(updatedSnap.currentVersion).toBe("0.2.0");
    expect((await session.client.updaterRestoredHandoff())?.silent).toBe(true);

    await session.client.updaterOpenReleaseNotes();
    expect(await session.client.externalUrls()).toEqual([
      "https://github.com/sigoai/sigo/releases/tag/desktop-nsh-v0.2.0",
    ]);

    // Subsequent restart must NOT announce completion a second time.
    await session.close();
    session = await launchNativeDesktop(root, {
      env: updateEnv(dataDir, feed, { SIGO_TEST_APP_VERSION: "0.2.0" }),
    });
    expect((await session.client.updaterSnapshot()).state).toBe("upToDate");
    expect(await session.client.updaterRestoredHandoff()).toBeNull();
  }

  test("DP-123: verified silent update during idle persists handoff and announces completion once", async () => {
    test.setTimeout(90_000);
    await verifySilentUpdateFlow("idle");
  });

  test("DP-124: verified silent update after window close persists handoff and announces completion once", async () => {
    test.setTimeout(90_000);
    await verifySilentUpdateFlow("window-closed");
  });

  test("DP-125: explicit update relaunch writes 0600 handoff receipt, restores placement/route/tab, and clears receipt", async () => {
    test.setTimeout(90_000);
    root = mkdtempSync(join(tmpdir(), "sigo-nsh-upd-dp125-"));
    const dataDir = join(root, "app-data");
    feed = await startNativeUpdateFeedServer({ version: "0.2.0", mode: "auto" });

    session = await launchNativeDesktop(root, { env: updateEnv(dataDir, feed) });
    await session.client.updaterRecordWindowContext({
      route: "/computers/local",
      activeTab: "BBBB-tab",
      windowBounds: { x: 41, y: 53, width: 1000, height: 740 },
    });
    await session.client.updaterCheck(true);
    await expect
      .poll(() => session!.client.updaterSnapshot())
      .toMatchObject({
        state: "readyToRestart",
        availableVersion: "0.2.0",
      });

    await session.client.updaterInstall(false);
    await session.close();
    session = undefined;

    const receiptPath = join(dataDir, "update-handoff.json");
    expect(existsSync(receiptPath)).toBe(true);
    expect(statSync(receiptPath).mode & 0o777).toBe(0o600);

    // Relaunch on v0.2.0 restores placement, route, tab, and deletes the receipt file.
    session = await launchNativeDesktop(root, {
      env: updateEnv(dataDir, feed, { SIGO_TEST_APP_VERSION: "0.2.0" }),
    });
    expect((await session.client.updaterSnapshot()).state).toBe("updateComplete");
    expect(await session.client.updaterRestoredHandoff()).toEqual({
      targetVersion: "0.2.0",
      releaseNotesUrl: "https://github.com/sigoai/sigo/releases/tag/desktop-nsh-v0.2.0",
      route: "/computers/local",
      activeTab: "BBBB-tab",
      windowBounds: { x: 41, y: 53, width: 1000, height: 740 },
      silent: false,
    });
    expect(existsSync(receiptPath)).toBe(false);
  });

  test("DP-126: checks anonymously, fails silently in background, redacts manual errors, rejects invalid inputs, and rejects tampered or .nshpkg manifests", async () => {
    test.setTimeout(90_000);
    root = mkdtempSync(join(tmpdir(), "sigo-nsh-upd-dp126-"));
    const dataDir = join(root, "app-data");
    feed = await startNativeUpdateFeedServer({ version: "0.2.0", mode: "error" });

    session = await launchNativeDesktop(root, { env: updateEnv(dataDir, feed) });

    // Background failure stays silent and sends anonymous headers only.
    await session.client.updaterCheck(false);
    await expect.poll(() => feed!.requests.length).toBeGreaterThanOrEqual(2);
    for (const req of feed.requests) {
      expect(req.headers.authorization).toBeUndefined();
      expect(req.headers.cookie).toBeUndefined();
      expect(Object.keys(req.headers).some((k) => k.startsWith("x-sigo-"))).toBe(false);
    }
    expect((await session.client.updaterSnapshot()).errorMessage).toBe("");

    // Manual failure shows redacted message without leaking internal server body.
    await session.client.updaterCheck(true);
    await expect
      .poll(() => session!.client.updaterSnapshot())
      .toMatchObject({
        state: "error",
        errorMessage: "Could not check for updates. Please try again.",
      });

    // Tampered manifest signature fails closed.
    feed.state.mode = "tamperedManifest";
    await session.client.updaterCheck(true);
    await expect
      .poll(() => session!.client.updaterSnapshot())
      .toMatchObject({
        state: "error",
        errorMessage: "Could not check for updates. Please try again.",
      });

    // Manifest attempting `.nshpkg` OTA package is rejected (ADR-0087 section 7).
    feed.state.mode = "otaPackage";
    await session.client.updaterCheck(true);
    await expect
      .poll(() => session!.client.updaterSnapshot())
      .toMatchObject({
        state: "error",
        errorMessage: "Could not check for updates. Please try again.",
      });

    // Paused feed (no platform asset) transitions to paused without offering an update.
    feed.state.mode = "paused";
    await session.client.updaterCheck(true);
    await expect
      .poll(() => session!.client.updaterSnapshot())
      .toMatchObject({
        state: "paused",
        availableVersion: "",
        toastVisible: false,
      });

    // Invalid inputs return stable generic errors.
    await expect(session.client.call("updater.setAutoCheck", { enabled: "yes" })).rejects.toThrow(
      "Invalid update setting.",
    );
    await expect(session.client.updaterDismiss("not-a-semver")).rejects.toBeInstanceOf(
      AutomationRpcError,
    );

    // Preference persists to app data dir with 0600, never inside SIGO_STATE_DIR.
    await session.client.updaterSetAutoCheck(false);
    expect(existsSync(join(dataDir, "update-preferences.json"))).toBe(true);
    expect(existsSync(join(root, "state", "update-preferences.json"))).toBe(false);
    expect(statSync(join(dataDir, "update-preferences.json")).mode & 0o777).toBe(0o600);
  });

  test("DP-127 & DP-128: honors autoCheck=false across restart, streams download progress, suppresses connection notices on restart, and recovers on failed install", async () => {
    test.setTimeout(90_000);
    root = mkdtempSync(join(tmpdir(), "sigo-nsh-upd-dp127-"));
    const dataDir = join(root, "app-data");
    feed = await startNativeUpdateFeedServer({
      version: "0.2.0",
      mode: "auto",
      archiveBytes: Buffer.alloc(64 * 1024, 0x5a),
      delayArchiveMs: 150,
    });

    session = await launchNativeDesktop(root, { env: updateEnv(dataDir, feed) });
    await session.client.updaterSetAutoCheck(false);

    // Restart and confirm autoCheck=false persisted; check stops in available without downloading.
    await session.close();
    session = await launchNativeDesktop(root, { env: updateEnv(dataDir, feed) });
    expect((await session.client.updaterSnapshot()).autoCheck).toBe(false);

    await session.client.updaterCheck(true);
    await expect
      .poll(() => session!.client.updaterSnapshot())
      .toMatchObject({
        state: "available",
        availableVersion: "0.2.0",
      });

    // Explicit download transitions through downloading -> readyToRestart.
    await session.client.updaterDownload();
    await expect
      .poll(() => session!.client.updaterSnapshot())
      .toMatchObject({
        state: "readyToRestart",
        availableVersion: "0.2.0",
        progressPercent: 100,
      });

    // Simulate failed install (DP-128): restores flags and surfaces redacted error cleanly.
    await session.client.updaterSetInstallBehavior("fail");
    await expect(session.client.updaterInstall(false)).rejects.toThrow(
      "Could not install the update. Please try again.",
    );
    const afterFailure = await session.client.updaterSnapshot();
    expect(afterFailure.state).toBe("readyToRestart");
    expect(afterFailure.restarting).toBe(false);
    expect(afterFailure.suppressConnectionNotices).toBe(false);
    expect(afterFailure.errorMessage).toBe("Could not install the update. Please try again.");

    // Retry with working install: suppresses connection notices, skips quit dialogs, exits cleanly.
    expect(await session.client.quitDialogs()).toEqual([]);
    await session.client.updaterSetInstallBehavior("succeedAndQuit");
    const restarting = await session.client.updaterInstall(false);
    expect(restarting.restarting).toBe(true);
    expect(restarting.suppressConnectionNotices).toBe(true);
  });

  test("DP-129: SIGO_DISABLE_AUTO_UPDATE=1 disables update checks and makes zero network requests", async () => {
    test.setTimeout(60_000);
    root = mkdtempSync(join(tmpdir(), "sigo-nsh-upd-dp129-"));
    const dataDir = join(root, "app-data");
    feed = await startNativeUpdateFeedServer({ version: "0.2.0", mode: "auto" });

    session = await launchNativeDesktop(root, {
      env: updateEnv(dataDir, feed, { SIGO_DISABLE_AUTO_UPDATE: "1" }),
    });
    const initial = await session.client.updaterSnapshot();
    expect(initial.disabled).toBe(true);
    expect(initial.menuEnabled).toBe(false);

    await session.client.updaterCheck(true);
    await new Promise((resolveWait) => setTimeout(resolveWait, 300));
    expect(feed.requests).toHaveLength(0);
    expect((await session.client.updaterSnapshot()).state).toBe("upToDate");
  });
});
