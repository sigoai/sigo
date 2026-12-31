import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import {
  AutomationRpcError,
  launchNativeDesktop,
  type NativeDesktopSession,
} from "./desktop-native-fixture.ts";
import { clickView, messageText } from "./desktop-native-ui.ts";
import {
  startNativeUpdateFeedServer,
  type NativeUpdateFeedServer,
} from "./desktop-native-updates-fixture.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// Native NSH Desktop updater and signed minimum-version E2E suite (ADR-0087 section 7, SIGO-1051).
// Ports DP-121..DP-129 onto the packaged Apple Silicon NSH app + local signed HTTP feed fixture.

const hc = process.env.SIGO_TEST_HC;

function resolveSigoBin(): string | undefined {
  try {
    const bin = compiledSigo();
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

const NOTES_URL = "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0";

const offered = (version: string) => ({
  state: { kind: "available", version, selfInstall: false },
});
const READY = { state: { kind: "ready", version: "0.2.0" } };
const CHECK_FAILED = { state: { kind: "failed", step: "check" } };

/** One line per install, naming how Sigo comes back. It outlives the app. */
function recordedInstalls(dataDir: string): string[] {
  const log = join(dataDir, "test-installs.log");
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
}

function handoffReceipt(dataDir: string): unknown {
  return JSON.parse(readFileSync(join(dataDir, "update-handoff.json"), "utf8"));
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test.describe("native NSH desktop updates @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let session: NativeDesktopSession | undefined;
  let feed: NativeUpdateFeedServer | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;

  test.afterEach(async () => {
    if (session) {
      await session.close();
      session = undefined;
    }
    if (feed) {
      await feed.close();
      feed = undefined;
    }
    if (core) {
      await core.stop();
      core = undefined;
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
      // Only the specs of the schedule itself wait for a check they did not ask for.
      SIGO_TEST_UPDATE_STARTUP_DELAY_MS: "3600000",
      ...extra,
    };
  }

  test("DP-121: a version is announced once, which persists with 0600 across restart, reappears for newer version, and syncs tray item", async () => {
    test.setTimeout(90_000);
    root = mkdtempSync(join(tmpdir(), "sigo-nsh-upd-dp121-"));
    const dataDir = join(root, "app-data");
    feed = await startNativeUpdateFeedServer({ version: "0.1.0", mode: "manual" });

    session = await launchNativeDesktop(root, { env: updateEnv(dataDir, feed) });
    await session.client.updaterCheck(false);
    await expect
      .poll(() => session!.client.updaterSnapshot())
      .toMatchObject({
        state: { kind: "upToDate", confirmed: true },
        announce: false,
      });
    expect((await session.client.traySnapshot()).labels).toEqual([
      "Open Sigo",
      "New agent",
      "Quit Sigo",
    ]);

    // Publish 0.2.0 and check: tray inserts Download Update right after Open Sigo and the version is news.
    feed.state.version = "0.2.0";
    await session.client.updaterCheck(true);
    await expect
      .poll(() => session!.client.updaterSnapshot())
      .toMatchObject({
        ...offered("0.2.0"),
        menuLabel: "Download Update (v0.2.0)...",
      });
    await expect
      .poll(async () => (await session!.client.traySnapshot()).labels)
      .toEqual(["Open Sigo", "Download Update (v0.2.0)", "New agent", "Quit Sigo"]);

    // Clicking the tray update action opens the validated release URL.
    await session.client.clickTray("desktop-update-action");
    expect(await session.client.externalUrls()).toEqual([
      "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0",
    ]);

    // Having been told persists 0600 preferences in app data dir (not SIGO_STATE_DIR).
    expect(await messageText(session.client)).toContain("Sigo 0.2.0 is available");
    await expect.poll(async () => (await session!.client.updaterSnapshot()).announce).toBe(false);

    const prefsPath = join(dataDir, "update-preferences.json");
    expect(existsSync(prefsPath)).toBe(true);
    expect(statSync(prefsPath).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(prefsPath, "utf8"))).toEqual({
      autoCheck: true,
      dismissedVersion: "0.2.0",
    });

    // Restarting with the same app data says nothing more about 0.2.0 while the tray keeps its action.
    await session.close();
    session = await launchNativeDesktop(root, { env: updateEnv(dataDir, feed) });
    await session.client.updaterCheck(false);
    await expect
      .poll(() => session!.client.updaterSnapshot())
      .toMatchObject({
        ...offered("0.2.0"),
        announce: false,
      });
    expect((await session.client.traySnapshot()).labels).toEqual([
      "Open Sigo",
      "Download Update (v0.2.0)",
      "New agent",
      "Quit Sigo",
    ]);

    // Bumping to 0.3.0 is news again and updates tray label.
    feed.state.version = "0.3.0";
    await session.client.updaterCheck(true);
    await expect
      .poll(() => session!.client.updaterSnapshot())
      .toMatchObject({
        ...offered("0.3.0"),
      });
    expect(await messageText(session.client)).toContain("Sigo 0.3.0 is available");
    expect((await session.client.traySnapshot()).labels).toEqual([
      "Open Sigo",
      "Download Update (v0.3.0)",
      "New agent",
      "Quit Sigo",
    ]);
  });

  test("DP-122: a signed minimum version stays required until Sigo updates itself, and tampered or expired policies are rejected", async () => {
    test.setTimeout(90_000);
    root = mkdtempSync(join(tmpdir(), "sigo-nsh-upd-dp122-"));
    const dataDir = join(root, "app-data");
    feed = await startNativeUpdateFeedServer({
      version: "0.1.0",
      mode: "manual",
      minimumVersion: "0.2.0",
    });

    session = await launchNativeDesktop(root, { env: updateEnv(dataDir, feed) });
    await session.client.updaterCheck(true);
    await expect
      .poll(() => session!.client.updaterSnapshot())
      .toMatchObject({
        state: { kind: "upToDate" },
        requiredVersion: "0.2.0",
        menuLabel: "Update Required (v0.2.0)...",
      });
    expect((await session.client.updaterMarkAnnounced()).requiredVersion).toBe("0.2.0");

    // Release notes & download actions open validated URLs.
    await session.client.updaterOpenReleaseNotes();
    await session.client.updaterOpenDownloadPage();
    expect(await session.client.externalUrls()).toEqual([NOTES_URL, NOTES_URL]);

    // Tampered minimum-version signature fails closed.
    feed.state.tamperMinimumVersion = true;
    await session.client.updaterCheck(true);
    await expect.poll(() => session!.client.updaterSnapshot()).toMatchObject(CHECK_FAILED);

    // Expired minimum-version policy fails closed.
    feed.state.tamperMinimumVersion = false;
    feed.state.expiredMinimumVersion = true;
    await session.client.updaterCheck(true);
    await expect.poll(() => session!.client.updaterSnapshot()).toMatchObject(CHECK_FAILED);

    // With an archive in the feed, Sigo gets the required version by itself.
    feed.state.expiredMinimumVersion = false;
    feed.state.version = "0.2.0";
    feed.state.mode = "auto";
    await session.client.updaterCheck(false);
    await expect
      .poll(() => session!.client.updaterSnapshot())
      .toMatchObject({ ...READY, requiredVersion: "0.2.0" });
  });

  async function verifySilentUpdateFlow(label: "idle" | "window-closed"): Promise<void> {
    root = mkdtempSync(join(tmpdir(), `sigo-nsh-upd-${label}-`));
    const dataDir = join(root, "app-data");
    feed = await startNativeUpdateFeedServer({ version: "0.2.0", mode: "auto" });

    session = await launchNativeDesktop(root, { env: updateEnv(dataDir, feed) });
    await session.client.updaterCheck(false);
    await expect.poll(() => session!.client.updaterSnapshot()).toMatchObject(READY);

    await session.client.updaterInstall(true);
    await session.close();
    session = undefined;

    // Relaunch on v0.2.0: says so exactly once.
    session = await launchNativeDesktop(root, {
      env: updateEnv(dataDir, feed, { SIGO_TEST_APP_VERSION: "0.2.0" }),
    });
    expect(await messageText(session.client)).toContain("Sigo is updated to 0.2.0");
    await expect
      .poll(() => session!.client.updaterSnapshot())
      .toMatchObject({ justUpdated: false, currentVersion: "0.2.0" });
    expect((await session.client.updaterRestoredHandoff())?.silent).toBe(true);

    await session.client.updaterOpenReleaseNotes();
    expect(await session.client.externalUrls()).toEqual([
      "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0",
    ]);

    // Subsequent restart must NOT announce completion a second time.
    await session.close();
    session = await launchNativeDesktop(root, {
      env: updateEnv(dataDir, feed, { SIGO_TEST_APP_VERSION: "0.2.0" }),
    });
    expect((await session.client.updaterSnapshot()).justUpdated).toBe(false);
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
    await expect.poll(() => session!.client.updaterSnapshot()).toMatchObject(READY);

    // The way of the person: `Update` at the foot of the sidebar (design decision 0260).
    await clickView(session.client, "sidebar-update-ready");
    const receiptPath = join(dataDir, "update-handoff.json");
    await expect.poll(() => existsSync(receiptPath)).toBe(true);
    await session.close();
    session = undefined;

    expect(statSync(receiptPath).mode & 0o777).toBe(0o600);

    // Relaunch on v0.2.0 restores placement, route, tab, and deletes the receipt file.
    session = await launchNativeDesktop(root, {
      env: updateEnv(dataDir, feed, { SIGO_TEST_APP_VERSION: "0.2.0" }),
    });
    expect(await messageText(session.client)).toContain("Sigo is updated to 0.2.0");
    expect(await session.client.updaterRestoredHandoff()).toEqual({
      targetVersion: "0.2.0",
      releaseNotesUrl: "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0",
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
    expect((await session.client.updaterSnapshot()).state.kind).not.toBe("failed");

    // A manual check shows that it failed, without what the server said.
    await session.client.updaterCheck(true);
    await expect.poll(() => session!.client.updaterSnapshot()).toMatchObject(CHECK_FAILED);

    // Tampered manifest signature fails closed.
    feed.state.mode = "tamperedManifest";
    await session.client.updaterCheck(true);
    await expect.poll(() => session!.client.updaterSnapshot()).toMatchObject(CHECK_FAILED);

    // Manifest attempting `.nshpkg` OTA package is rejected (ADR-0087 section 7).
    feed.state.mode = "otaPackage";
    await session.client.updaterCheck(true);
    await expect.poll(() => session!.client.updaterSnapshot()).toMatchObject(CHECK_FAILED);

    // Paused feed (no platform asset) offers no update.
    feed.state.mode = "paused";
    await session.client.updaterCheck(true);
    await expect
      .poll(() => session!.client.updaterSnapshot())
      .toMatchObject({
        state: { kind: "upToDate", confirmed: true },
        announce: false,
      });

    // Invalid inputs return stable generic errors.
    await expect(session.client.call("updater.setAutoCheck", { enabled: "yes" })).rejects.toThrow(
      "Invalid update setting.",
    );
    await expect(session.client.updaterInstall()).rejects.toBeInstanceOf(AutomationRpcError);

    // Preference persists to app data dir with 0600, never inside SIGO_STATE_DIR.
    await session.client.updaterSetAutoCheck(false);
    expect(existsSync(join(dataDir, "update-preferences.json"))).toBe(true);
    expect(existsSync(join(root, "state", "update-preferences.json"))).toBe(false);
    expect(statSync(join(dataDir, "update-preferences.json")).mode & 0o777).toBe(0o600);
  });

  test("DP-127 & DP-128: honors autoCheck=false across restart, downloads when asked, and recovers from a failed install", async () => {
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
        state: { kind: "available", version: "0.2.0", selfInstall: true },
      });

    // Explicit download ends in a version that is ready.
    await session.client.updaterUpdate();
    await expect.poll(() => session!.client.updaterSnapshot()).toMatchObject(READY);

    // A failed install (DP-128) leaves this version running and is not tried again unasked.
    await session.client.updaterSetInstallBehavior("fail");
    await expect(session.client.updaterInstall(false)).rejects.toThrow(
      "Could not install the update. Please try again.",
    );
    expect((await session.client.updaterSnapshot()).state).toEqual({
      kind: "failed",
      step: "install",
    });
    expect(existsSync(join(dataDir, "update-handoff.json"))).toBe(false);
    expect(recordedInstalls(dataDir)).toEqual([]);

    // Trying again gets the update back, and this time it installs.
    await session.client.updaterSetInstallBehavior("succeedAndQuit");
    await session.client.updaterUpdate();
    await expect.poll(() => session!.client.updaterSnapshot()).toMatchObject(READY);
    expect((await session.client.updaterInstall(false)).state.kind).toBe("restarting");
    expect(recordedInstalls(dataDir)).toEqual(["Front"]);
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
    expect((await session.client.updaterSnapshot()).state.kind).toBe("upToDate");
  });

  /** Launches with an update that the scheduled startup check finds and downloads by itself. */
  async function launchWithReadyUpdate(dataDir: string): Promise<NativeDesktopSession> {
    feed = await startNativeUpdateFeedServer({ version: "0.2.0", mode: "auto" });
    session = await launchNativeDesktop(root!, {
      env: updateEnv(dataDir, feed, { SIGO_TEST_UPDATE_STARTUP_DELAY_MS: "500" }),
    });
    await expect
      .poll(() => session!.client.updaterSnapshot(), { timeout: 15_000 })
      .toMatchObject(READY);
    return session;
  }

  test("DP-126: the startup check finds and downloads an update without anyone asking", async () => {
    test.setTimeout(60_000);
    root = mkdtempSync(join(tmpdir(), "sigo-nsh-upd-startup-"));
    const dataDir = join(root, "app-data");
    const app = await launchWithReadyUpdate(dataDir);

    // The menu follows the updater state on the next render.
    await expect
      .poll(() => app.client.applicationMenuItem(["Sigo", "Restart to Update (v0.2.0)..."]))
      .toBe(true);
    // The window is open and in use, so the update waits past two looks at the idle time.
    await new Promise((resolveWait) => setTimeout(resolveWait, 11_000));
    expect(recordedInstalls(dataDir)).toEqual([]);
  });

  test("DP-124: closing the window installs a ready update silently and comes back hidden", async () => {
    test.setTimeout(60_000);
    root = mkdtempSync(join(tmpdir(), "sigo-nsh-upd-closed-"));
    const dataDir = join(root, "app-data");
    const app = await launchWithReadyUpdate(dataDir);
    expect(recordedInstalls(dataDir)).toEqual([]);

    await app.client.windowClose();
    await expect.poll(() => recordedInstalls(dataDir), { timeout: 15_000 }).toEqual(["Hidden"]);
    await expect.poll(() => isRunning(app.pid), { timeout: 10_000 }).toBe(false);
    expect(handoffReceipt(dataDir)).toMatchObject({ targetVersion: "0.2.0", silent: true });
  });

  test("DP-123: fifteen idle minutes install a ready update silently behind other apps", async () => {
    test.setTimeout(60_000);
    root = mkdtempSync(join(tmpdir(), "sigo-nsh-upd-away-"));
    const dataDir = join(root, "app-data");
    const app = await launchWithReadyUpdate(dataDir);

    writeFileSync(app.idleSecondsFile, "900");
    await expect.poll(() => recordedInstalls(dataDir), { timeout: 15_000 }).toEqual(["Behind"]);
    await expect.poll(() => isRunning(app.pid), { timeout: 10_000 }).toBe(false);
    expect(handoffReceipt(dataDir)).toMatchObject({ targetVersion: "0.2.0", silent: true });
  });

  test("DP-124: a normal quit applies a ready update and does not start Sigo again", async () => {
    test.setTimeout(60_000);
    root = mkdtempSync(join(tmpdir(), "sigo-nsh-upd-quit-"));
    const dataDir = join(root, "app-data");
    const app = await launchWithReadyUpdate(dataDir);

    // The Quit item goes through `quitRequest` and `runNativeQuitFlow`, as Command-Q does.
    await app.client.applicationMenuItem(["Sigo", "Quit Sigo"], true).catch(() => {
      // Sigo may be gone before it answers.
    });
    await expect.poll(() => isRunning(app.pid), { timeout: 15_000 }).toBe(false);
    expect(recordedInstalls(dataDir)).toEqual(["Never"]);
    expect(handoffReceipt(dataDir)).toMatchObject({ targetVersion: "0.2.0", silent: true });
  });

  test("DP-125: an update restart reopens the Tab and page the user was on", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc || !sigoBin, "Requires SIGO_TEST_HC and compiled Rust sigo binary.");
    test.setTimeout(120_000);
    root = mkdtempSync("/tmp/sigo-1194-view-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "update-view", coreSocket);
    await seedSinglePaneSpace(coreSocket);
    const dataDir = join(root, "app-data");
    feed = await startNativeUpdateFeedServer({ version: "0.2.0", mode: "auto" });
    const launch = (extra: Record<string, string> = {}) =>
      launchNativeDesktop(root!, {
        coreSocket,
        daemon: true,
        env: updateEnv(dataDir, feed!, extra),
      });

    session = await launch();
    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).activeTabId, { timeout: 20_000 })
      .not.toBe("");
    const firstTab = (await session.client.layoutSnapshot()).activeTabId;
    await session.client.layoutDispatchIntent({ type: "createTab" });
    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).tabs.length, { timeout: 10_000 })
      .toBe(2);
    // Which Tab a launch opens on by itself is learned from a restart without an update.
    await session.close();
    session = await launch();
    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).tabs.length, { timeout: 20_000 })
      .toBe(2);
    const { activeTabId: defaultTab, tabs } = await session.client.layoutSnapshot();
    const tab = tabs.find(({ id }) => id !== defaultTab)?.id ?? firstTab;
    await session.client.layoutDispatchIntent({ type: "selectTab", tabId: tab });
    const route = (await session.client.webviewOpenTab({ route: "/?tab=documents" })).activeRoute;
    // The shell reports a change once it settles.
    await new Promise((resolveWait) => setTimeout(resolveWait, 1_000));

    await session.client.updaterCheck(true);
    await expect.poll(() => session!.client.updaterSnapshot()).toMatchObject(READY);
    await session.client.updaterInstall(false);
    await session.close();
    expect(handoffReceipt(dataDir)).toMatchObject({ route, activeTab: tab, silent: false });

    session = await launch({ SIGO_TEST_APP_VERSION: "0.2.0" });
    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).activeTabId, { timeout: 20_000 })
      .toBe(tab);
    await expect
      .poll(() => session!.client.webviewState(), { timeout: 10_000 })
      .toMatchObject({ presentation: { kind: "page" }, activeRoute: route });
  });
});
