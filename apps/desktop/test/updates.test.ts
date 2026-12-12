import { mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  compareSemver,
  defaultReleaseNotesUrl,
  resolveFeedUrl,
  resolveUpdateOrigin,
  updateManifestSchema,
  type UpdateManifest,
} from "../src/update-manifest.ts";
import { UPDATE_PREFERENCES_FILENAME } from "../src/update-preferences.ts";
import type { NativeUpdaterAdapter } from "../src/updater-adapter.ts";
import {
  buildUpdateMenuItem,
  DEFAULT_STARTUP_CHECK_DELAY_MS,
  DESKTOP_UPDATE_MENU_ITEM_ID,
  DesktopUpdates,
  PERIODIC_CHECK_INTERVAL_MS,
  RESUME_CHECK_MIN_INTERVAL_MS,
  resolveAppVersion,
  type DesktopUpdateSnapshot,
} from "../src/updates.ts";

function makeManifest(overrides: Partial<UpdateManifest> = {}): UpdateManifest {
  const version = overrides.version ?? "0.2.0";
  const releaseNotesUrl = overrides.releaseNotesUrl ?? defaultReleaseNotesUrl(version);
  return {
    schemaVersion: 1,
    channel: "stable",
    version,
    publishedAt: "2026-12-09T12:00:00Z",
    paused: false,
    releaseNotesUrl,
    feedPath: `releases/v${version}/`,
    platforms: {
      "darwin-arm64": { mode: "auto", downloadUrl: releaseNotesUrl },
      "darwin-x64": { mode: "auto", downloadUrl: releaseNotesUrl },
      "linux-x64": { mode: "auto", downloadUrl: releaseNotesUrl },
      "linux-arm64": { mode: "auto", downloadUrl: releaseNotesUrl },
      "win32-x64": { mode: "manual", downloadUrl: releaseNotesUrl },
    },
    ...overrides,
  };
}

describe("update-manifest validation and URL safety", () => {
  test("accepts production HTTPS default and explicit loopback HTTP overrides, rejecting insecure non-loopback origins", () => {
    expect(resolveUpdateOrigin(undefined)).toEqual({
      origin: new URL("https://updates.sigo.sh"),
      isOverride: false,
    });
    expect(resolveUpdateOrigin("https://mirror.example.com")).toEqual({
      origin: new URL("https://mirror.example.com"),
      isOverride: true,
    });
    expect(resolveUpdateOrigin("http://127.0.0.1:4321")).toEqual({
      origin: new URL("http://127.0.0.1:4321"),
      isOverride: true,
    });
    expect(resolveUpdateOrigin("http://[::1]:4321")).toEqual({
      origin: new URL("http://[::1]:4321"),
      isOverride: true,
    });

    expect(resolveUpdateOrigin("http://updates.sigo.sh")).toBeUndefined();
    expect(resolveUpdateOrigin("http://localhost:4321")).toBeUndefined();
    expect(resolveUpdateOrigin("https://user:pass@updates.sigo.sh")).toBeUndefined();
    expect(resolveUpdateOrigin("https://updates.sigo.sh/stable")).toBeUndefined();
    expect(resolveUpdateOrigin("https://updates.sigo.sh?x=1")).toBeUndefined();
    expect(resolveUpdateOrigin("javascript:alert(1)")).toBeUndefined();
  });

  test("rejects cross-origin, absolute, traversal, and query-smuggled feedPath values", () => {
    const origin = new URL("https://updates.sigo.sh");
    expect(resolveFeedUrl(origin, "releases/v0.2.0/")?.href).toBe(
      "https://updates.sigo.sh/releases/v0.2.0/",
    );
    expect(resolveFeedUrl(origin, "https://evil.example/releases/v0.2.0/")).toBeUndefined();
    expect(resolveFeedUrl(origin, "//evil.example/releases/v0.2.0/")).toBeUndefined();
    expect(resolveFeedUrl(origin, "/releases/v0.2.0/")).toBeUndefined();
    expect(resolveFeedUrl(origin, "releases/../v0.2.0/")).toBeUndefined();
    expect(resolveFeedUrl(origin, "releases/v0.2.0/?token=1")).toBeUndefined();
    expect(resolveFeedUrl(origin, "releases/v0.2.0/#frag")).toBeUndefined();
  });

  test("validates manifest schema constraints including feedPath match, minimumVersion bound, and release link allowlist", () => {
    expect(updateManifestSchema.safeParse(makeManifest()).success).toBe(true);
    expect(updateManifestSchema.safeParse(makeManifest({ minimumVersion: "0.2.0" })).success).toBe(
      true,
    );

    // Unknown field rejected by strictObject.
    expect(updateManifestSchema.safeParse({ ...makeManifest(), extraField: "nope" }).success).toBe(
      false,
    );
    // feedPath mismatch.
    expect(
      updateManifestSchema.safeParse(makeManifest({ feedPath: "releases/v0.1.9/" })).success,
    ).toBe(false);
    // minimumVersion exceeding version.
    expect(
      updateManifestSchema.safeParse(makeManifest({ version: "0.2.0", minimumVersion: "0.3.0" }))
        .success,
    ).toBe(false);
    // Prerelease or 0.0.0 version rejected.
    expect(updateManifestSchema.safeParse(makeManifest({ version: "0.2.0-beta.1" })).success).toBe(
      false,
    );
    expect(updateManifestSchema.safeParse(makeManifest({ version: "0.0.0" })).success).toBe(false);
    // Non-allowlisted releaseNotesUrl rejected.
    expect(
      updateManifestSchema.safeParse(
        makeManifest({ releaseNotesUrl: "https://evil.example/release" }),
      ).success,
    ).toBe(false);
    // HTTP releaseNotesUrl rejected.
    expect(
      updateManifestSchema.safeParse(
        makeManifest({
          releaseNotesUrl: "http://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0",
        }),
      ).success,
    ).toBe(false);
  });

  test("compares strict three-part semver numerically", () => {
    expect(compareSemver("0.10.0", "0.2.0")).toBe(1);
    expect(compareSemver("0.2.0", "0.2.0")).toBe(0);
    expect(compareSemver("0.1.9", "0.2.0")).toBe(-1);
    expect(compareSemver("0.2.0", "0.0.0")).toBe(1);
  });
});

describe("DesktopUpdates controller", () => {
  let root: string;
  let server: Server | undefined;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sigo-updates-ctrl-"));
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server?.close(() => resolve()));
      server = undefined;
    }
    rmSync(root, { recursive: true, force: true });
  });

  test("defaults to disabled when unpackaged without override or when SIGO_DISABLE_AUTO_UPDATE=1", async () => {
    let fetched = 0;
    const unpackaged = new DesktopUpdates({
      userData: root,
      appVersion: "0.1.0",
      isPackaged: false,
      env: {},
      platform: "darwin",
      arch: "arm64",
      openExternal: async () => undefined,
      fetchManifest: async () => {
        fetched += 1;
        return { status: 200, bodyText: JSON.stringify(makeManifest()) };
      },
    });
    expect(unpackaged.state().status).toBe("disabled");
    expect((await unpackaged.check({ manual: true })).status).toBe("disabled");
    expect(fetched).toBe(0);

    const disabledByEnv = new DesktopUpdates({
      userData: root,
      appVersion: "0.1.0",
      isPackaged: true,
      env: { SIGO_DISABLE_AUTO_UPDATE: "1" },
      platform: "darwin",
      arch: "arm64",
      openExternal: async () => undefined,
      fetchManifest: async () => {
        fetched += 1;
        return { status: 200, bodyText: JSON.stringify(makeManifest()) };
      },
    });
    expect(disabledByEnv.state().status).toBe("disabled");
    expect((await disabledByEnv.check({ manual: true })).status).toBe("disabled");
    expect(fetched).toBe(0);

    const invalidOverride = new DesktopUpdates({
      userData: root,
      appVersion: "0.1.0",
      isPackaged: true,
      env: { SIGO_UPDATES_URL: "http://updates.example.com" },
      platform: "darwin",
      arch: "arm64",
      openExternal: async () => undefined,
      onError: () => undefined,
      fetchManifest: async () => {
        fetched += 1;
        return { status: 200, bodyText: JSON.stringify(makeManifest()) };
      },
    });
    expect(invalidOverride.state().status).toBe("disabled");
    expect(fetched).toBe(0);
  });

  test("only honors SIGO_TEST_APP_VERSION when unpackaged", () => {
    expect(resolveAppVersion("0.0.0", false, { SIGO_TEST_APP_VERSION: "0.1.5" })).toBe("0.1.5");
    expect(resolveAppVersion("0.1.0", true, { SIGO_TEST_APP_VERSION: "9.9.9" })).toBe("0.1.0");
    expect(resolveAppVersion("0.0.0", false, { SIGO_TEST_APP_VERSION: "invalid" })).toBe("0.0.0");
  });

  test("handles up-to-date, downgrade rejection, paused emergency stop, and minimumVersion required flag", async () => {
    let manifest = makeManifest({ version: "0.2.0", minimumVersion: "0.1.5" });
    const controller = new DesktopUpdates({
      userData: root,
      appVersion: "0.1.0",
      isPackaged: true,
      env: {},
      platform: "darwin",
      arch: "arm64",
      openExternal: async () => undefined,
      now: () => 1_700_000_000_000,
      fetchManifest: async () => ({ status: 200, bodyText: JSON.stringify(manifest) }),
    });

    const available = await controller.check({ manual: true });
    expect(available).toMatchObject({
      status: "available_manual",
      currentVersion: "0.1.0",
      targetVersion: "0.2.0",
      required: true,
      canAutoUpdate: true,
      releaseNotesUrl: defaultReleaseNotesUrl("0.2.0"),
      downloadUrl: defaultReleaseNotesUrl("0.2.0"),
      lastCheckedAt: 1_700_000_000_000,
    });
    expect(controller.resolvedFeedUrl()?.href).toBe("https://updates.sigo.sh/releases/v0.2.0/");

    // Paused emergency stop suppresses rollout.
    manifest = makeManifest({ version: "0.2.0", paused: true, minimumVersion: "0.1.5" });
    const paused = await controller.check({ manual: true });
    expect(paused.status).toBe("up_to_date");
    expect(paused.required).toBe(false);
    expect(paused.targetVersion).toBeUndefined();

    // Downgrade (manifest.version < currentVersion) is rejected as up_to_date.
    const newerApp = new DesktopUpdates({
      userData: root,
      appVersion: "0.3.0",
      isPackaged: true,
      env: {},
      platform: "darwin",
      arch: "arm64",
      openExternal: async () => undefined,
      fetchManifest: async () => ({
        status: 200,
        bodyText: JSON.stringify(makeManifest({ version: "0.2.0" })),
      }),
    });
    const downgrade = await newerApp.check({ manual: false });
    expect(downgrade.status).toBe("up_to_date");
    expect(downgrade.targetVersion).toBeUndefined();
    expect(downgrade.required).toBe(false);
  });

  test("degrades Linux non-AppImage and Windows to manual mode while keeping Linux AppImage auto-capable", async () => {
    const manifest = makeManifest({ version: "0.2.0" });
    const fetchManifest = async () => ({ status: 200, bodyText: JSON.stringify(manifest) });

    const linuxNoAppImage = new DesktopUpdates({
      userData: root,
      appVersion: "0.1.0",
      isPackaged: true,
      env: {},
      platform: "linux",
      arch: "x64",
      openExternal: async () => undefined,
      fetchManifest,
    });
    const linuxNonAppSnap = await linuxNoAppImage.check({ manual: true });
    expect(linuxNonAppSnap.status).toBe("available_manual");
    expect(linuxNonAppSnap.canAutoUpdate).toBe(false);

    const linuxAppImage = new DesktopUpdates({
      userData: root,
      appVersion: "0.1.0",
      isPackaged: true,
      env: { APPIMAGE: "/opt/Sigo.AppImage" },
      platform: "linux",
      arch: "x64",
      openExternal: async () => undefined,
      fetchManifest,
    });
    const linuxAppSnap = await linuxAppImage.check({ manual: true });
    expect(linuxAppSnap.canAutoUpdate).toBe(true);

    const windows = new DesktopUpdates({
      userData: root,
      appVersion: "0.1.0",
      isPackaged: true,
      env: {},
      platform: "win32",
      arch: "x64",
      openExternal: async () => undefined,
      fetchManifest,
    });
    const winSnap = await windows.check({ manual: true });
    expect(winSnap.status).toBe("available_manual");
    expect(winSnap.canAutoUpdate).toBe(false);
  });

  test("deduplicates concurrent checks and upgrades background failure to manual error when joined manually", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const controller = new DesktopUpdates({
      userData: root,
      appVersion: "0.1.0",
      isPackaged: true,
      env: {},
      platform: "darwin",
      arch: "arm64",
      openExternal: async () => undefined,
      onError: () => undefined,
      fetchManifest: async () => {
        calls += 1;
        await gate;
        return { status: 503, bodyText: "service unavailable" };
      },
    });

    const bg = controller.check({ manual: false });
    const manual = controller.check({ manual: true });
    expect(controller.state().status).toBe("checking");
    expect(controller.state().manualCheck).toBe(true);
    release();

    const [bgResult, manualResult] = await Promise.all([bg, manual]);
    expect(calls).toBe(1);
    expect(bgResult.status).toBe("error");
    expect(manualResult.status).toBe("error");
    expect(manualResult.errorMessage).toBe("Could not check for updates. Please try again.");
  });

  test("keeps background check failures silent while exposing redacted errors on manual checks", async () => {
    const controller = new DesktopUpdates({
      userData: root,
      appVersion: "0.1.0",
      isPackaged: true,
      env: {},
      platform: "darwin",
      arch: "arm64",
      openExternal: async () => undefined,
      onError: () => undefined,
      fetchManifest: async () => {
        throw new Error("ECONNREFUSED 127.0.0.1:9999 internal detail");
      },
    });

    const bgFail = await controller.check({ manual: false });
    expect(bgFail.status).toBe("idle");
    expect(bgFail.errorMessage).toBeUndefined();

    const manualFail = await controller.check({ manual: true });
    expect(manualFail.status).toBe("error");
    expect(manualFail.errorMessage).toBe("Could not check for updates. Please try again.");
    expect(manualFail.errorMessage).not.toContain("ECONNREFUSED");
    expect(manualFail.errorMessage).not.toContain("127.0.0.1");
  });

  test("validates setAutoDownload and dismissVersion inputs with redacted errors and persists 0600 file in userData", () => {
    const controller = new DesktopUpdates({
      userData: root,
      appVersion: "0.1.0",
      isPackaged: true,
      env: {},
      platform: "darwin",
      arch: "arm64",
      openExternal: async () => undefined,
    });

    expect(() => controller.setAutoDownload("yes")).toThrow("Invalid update setting.");
    expect(() => controller.dismissVersion("not-a-semver")).toThrow("Invalid update version.");
    expect(() => controller.dismissVersion("0.0.0")).toThrow("Invalid update version.");

    const updated = controller.setAutoDownload(false);
    expect(updated.autoDownload).toBe(false);
    const dismissed = controller.dismissVersion("0.2.0");
    expect(dismissed.dismissedVersion).toBe("0.2.0");

    const prefsFile = join(root, UPDATE_PREFERENCES_FILENAME);
    expect(process.platform === "win32" ? 0o600 : statSync(prefsFile).mode & 0o777).toBe(0o600);

    // Reloading from the same userData directory preserves persisted preferences.
    const reloaded = new DesktopUpdates({
      userData: root,
      appVersion: "0.1.0",
      isPackaged: true,
      env: {},
      platform: "darwin",
      arch: "arm64",
      openExternal: async () => undefined,
    });
    expect(reloaded.state().autoDownload).toBe(false);
    expect(reloaded.state().dismissedVersion).toBe("0.2.0");
  });

  test("fetches manifest over loopback HTTP anonymously while bypassing env proxy variables", async () => {
    const seenRequests: { url: string | undefined; headers: IncomingHttpHeaders }[] = [];
    server = createServer((req, res) => {
      seenRequests.push({ url: req.url, headers: req.headers });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(makeManifest({ version: "0.2.0" })));
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;

    const opened: string[] = [];
    const controller = new DesktopUpdates({
      userData: root,
      appVersion: "0.0.0",
      isPackaged: false,
      env: {
        SIGO_UPDATES_URL: `http://127.0.0.1:${port}`,
        SIGO_TEST_APP_VERSION: "0.1.0",
        // Unreachable proxy must be bypassed for loopback test origins.
        NODE_USE_ENV_PROXY: "1",
        HTTP_PROXY: "http://127.0.0.1:1",
        HTTPS_PROXY: "http://127.0.0.1:1",
      },
      platform: "darwin",
      arch: "arm64",
      openExternal: async (url) => {
        opened.push(url);
      },
    });

    const snap = await controller.check({ manual: true });
    expect(snap.status).toBe("available_manual");
    expect(snap.currentVersion).toBe("0.1.0");
    expect(snap.targetVersion).toBe("0.2.0");

    expect(seenRequests).toHaveLength(1);
    expect(seenRequests[0]?.url).toBe("/stable/manifest.json");
    expect(seenRequests[0]?.headers.authorization).toBeUndefined();
    expect(seenRequests[0]?.headers.cookie).toBeUndefined();

    await controller.openReleaseNotes();
    await controller.openDownloadPage();
    expect(opened).toEqual([defaultReleaseNotesUrl("0.2.0"), defaultReleaseNotesUrl("0.2.0")]);
  });

  test("builds dynamic Sigo menu item descriptors with stable ID across states", () => {
    const base: DesktopUpdateSnapshot = {
      status: "idle",
      currentVersion: "0.1.0",
      autoDownload: true,
      required: false,
      canAutoUpdate: true,
    };
    const calls: string[] = [];
    const actions = {
      check: () => calls.push("check"),
      download: () => calls.push("download"),
      install: () => calls.push("install"),
      openDownloadPage: () => calls.push("openDownloadPage"),
    };

    const idleItem = buildUpdateMenuItem(base, actions);
    expect(idleItem.id).toBe(DESKTOP_UPDATE_MENU_ITEM_ID);
    expect(idleItem.label).toBe("Check for Updates...");
    expect(idleItem.enabled).toBe(true);

    const disabledItem = buildUpdateMenuItem({ ...base, status: "disabled" }, actions);
    expect(disabledItem.enabled).toBe(false);

    const checkingItem = buildUpdateMenuItem({ ...base, status: "checking" }, actions);
    expect(checkingItem.label).toBe("Checking for Updates...");
    expect(checkingItem.enabled).toBe(false);

    const manualItem = buildUpdateMenuItem(
      { ...base, status: "available_manual", targetVersion: "0.2.0" },
      actions,
    );
    expect(manualItem.label).toBe("Download Update (v0.2.0)...");
    expect(manualItem.enabled).toBe(true);

    const downloadingItem = buildUpdateMenuItem(
      {
        ...base,
        status: "downloading",
        targetVersion: "0.2.0",
        progress: { percent: 42.4, transferredBytes: 424, totalBytes: 1000 },
      },
      actions,
    );
    expect(downloadingItem.label).toBe("Downloading Update (42%)...");
    expect(downloadingItem.enabled).toBe(false);

    const downloadedItem = buildUpdateMenuItem(
      { ...base, status: "downloaded", targetVersion: "0.2.0" },
      actions,
    );
    expect(downloadedItem.label).toBe("Restart to Update (v0.2.0)...");
    expect(downloadedItem.enabled).toBe(true);

    // When available_manual has canAutoUpdate=true (autoDownload turned off), menu click triggers in-app download.
    const autoCapableManual = buildUpdateMenuItem(
      { ...base, status: "available_manual", targetVersion: "0.2.0", canAutoUpdate: true },
      actions,
    );
    autoCapableManual.click?.({} as never, undefined, {});
    // When canAutoUpdate=false (Windows / Linux non-AppImage), menu click opens GitHub Releases download page.
    const manualOnly = buildUpdateMenuItem(
      { ...base, status: "available_manual", targetVersion: "0.2.0", canAutoUpdate: false },
      actions,
    );
    manualOnly.click?.({} as never, undefined, {});
    expect(calls).toEqual(["download", "openDownloadPage"]);
  });

  test("auto-downloads on macOS and Linux AppImage when autoDownload is enabled, syncing progress and downloaded state", async () => {
    const snapshots: DesktopUpdateSnapshot[] = [];
    const menuLabels: (string | undefined)[] = [];
    let emitProgress!: (progress: {
      percent: number;
      transferredBytes: number;
      totalBytes: number;
    }) => void;
    let finishDownload!: () => void;

    const adapter: NativeUpdaterAdapter = {
      download: vi.fn(
        (feedUrl, options) =>
          new Promise<void>((resolve) => {
            expect(feedUrl.href).toBe("https://updates.sigo.sh/releases/v0.2.0/");
            emitProgress = (progress) => options?.onProgress?.(progress);
            finishDownload = resolve;
          }),
      ),
      quitAndInstall: vi.fn(async () => undefined),
    };

    const controller = new DesktopUpdates({
      userData: root,
      appVersion: "0.1.0",
      isPackaged: true,
      env: { APPIMAGE: "/opt/Sigo.AppImage" },
      platform: "linux",
      arch: "x64",
      adapter,
      openExternal: async () => undefined,
      fetchManifest: async () => ({
        status: 200,
        bodyText: JSON.stringify(makeManifest({ version: "0.2.0" })),
      }),
      onChange: (snap) => {
        snapshots.push(snap);
        menuLabels.push(controller.menuItem().label);
      },
    });

    const afterCheck = await controller.check({ manual: false });
    expect(afterCheck.status).toBe("downloading");
    expect(afterCheck.targetVersion).toBe("0.2.0");
    expect(afterCheck.progress).toEqual({ percent: 0, transferredBytes: 0, totalBytes: 0 });
    expect(adapter.download).toHaveBeenCalledTimes(1);

    emitProgress({ percent: 42.4, transferredBytes: 4240, totalBytes: 10000 });
    expect(controller.state().progress).toEqual({
      percent: 42.4,
      transferredBytes: 4240,
      totalBytes: 10000,
    });
    expect(controller.menuItem().label).toBe("Downloading Update (42%)...");

    finishDownload();
    await vi.waitFor(() => expect(controller.state().status).toBe("downloaded"));
    expect(controller.hasDownloadedUpdate()).toBe(true);
    expect(controller.state().progress).toBeUndefined();
    expect(controller.menuItem().label).toBe("Restart to Update (v0.2.0)...");
    expect(snapshots.map((item) => item.status)).toContain("downloading");
    expect(menuLabels).toContain("Downloading Update (42%)...");
    expect(menuLabels.at(-1)).toBe("Restart to Update (v0.2.0)...");
  });

  test("never invokes adapter on Linux non-AppImage or Windows manual mode even when autoDownload is true", async () => {
    const adapter: NativeUpdaterAdapter = {
      download: vi.fn(async () => undefined),
      quitAndInstall: vi.fn(async () => undefined),
    };
    const fetchManifest = async () => ({
      status: 200,
      bodyText: JSON.stringify(makeManifest({ version: "0.2.0" })),
    });

    const linuxNoAppImage = new DesktopUpdates({
      userData: root,
      appVersion: "0.1.0",
      isPackaged: true,
      env: {},
      platform: "linux",
      arch: "x64",
      adapter,
      openExternal: async () => undefined,
      fetchManifest,
    });
    const linuxSnap = await linuxNoAppImage.check({ manual: true });
    expect(linuxSnap.status).toBe("available_manual");
    expect(linuxSnap.canAutoUpdate).toBe(false);
    await linuxNoAppImage.download();
    expect(adapter.download).not.toHaveBeenCalled();

    const windows = new DesktopUpdates({
      userData: root,
      appVersion: "0.1.0",
      isPackaged: true,
      env: {},
      platform: "win32",
      arch: "x64",
      adapter,
      openExternal: async () => undefined,
      fetchManifest,
    });
    const winSnap = await windows.check({ manual: true });
    expect(winSnap.status).toBe("available_manual");
    expect(winSnap.canAutoUpdate).toBe(false);
    await windows.download();
    expect(adapter.download).not.toHaveBeenCalled();
  });

  test("autoDownload=false skips background download and allows explicit manual download with redacted errors", async () => {
    let failDownload = true;
    const adapter: NativeUpdaterAdapter = {
      download: vi.fn(async (_feedUrl, options) => {
        if (failDownload) {
          throw new Error("ETIMEDOUT internal mirror host 10.0.0.5");
        }
        options?.onProgress?.({ percent: 65, transferredBytes: 650, totalBytes: 1000 });
      }),
      quitAndInstall: vi.fn(async () => undefined),
    };

    const controller = new DesktopUpdates({
      userData: root,
      appVersion: "0.1.0",
      isPackaged: true,
      env: {},
      platform: "darwin",
      arch: "arm64",
      adapter,
      openExternal: async () => undefined,
      onError: () => undefined,
      fetchManifest: async () => ({
        status: 200,
        bodyText: JSON.stringify(makeManifest({ version: "0.2.0" })),
      }),
    });

    controller.setAutoDownload(false);
    const checked = await controller.check({ manual: true });
    expect(checked.status).toBe("available_manual");
    expect(checked.canAutoUpdate).toBe(true);
    expect(adapter.download).not.toHaveBeenCalled();

    // Manual download failure surfaces concise redacted error.
    const failed = await controller.download();
    expect(failed.status).toBe("error");
    expect(failed.errorMessage).toBe("Could not download the update. Please try again.");
    expect(failed.errorMessage).not.toContain("10.0.0.5");
    expect(failed.errorMessage).not.toContain("ETIMEDOUT");

    // Retrying manual download succeeds and reaches downloaded state.
    failDownload = false;
    const succeeded = await controller.download();
    expect(succeeded.status).toBe("downloaded");
    expect(succeeded.targetVersion).toBe("0.2.0");
    expect(succeeded.errorMessage).toBeUndefined();
  });

  test("keeps background auto-download failures silent and falls back to available_manual", async () => {
    const errors: string[] = [];
    const adapter: NativeUpdaterAdapter = {
      download: vi.fn(async () => {
        throw new Error("network reset 10.0.0.8");
      }),
      quitAndInstall: vi.fn(async () => undefined),
    };

    const controller = new DesktopUpdates({
      userData: root,
      appVersion: "0.1.0",
      isPackaged: true,
      env: {},
      platform: "darwin",
      arch: "arm64",
      adapter,
      openExternal: async () => undefined,
      onError: (msg) => errors.push(msg),
      fetchManifest: async () => ({
        status: 200,
        bodyText: JSON.stringify(makeManifest({ version: "0.2.0" })),
      }),
    });

    await controller.check({ manual: false });
    await vi.waitFor(() => expect(controller.state().status).toBe("available_manual"));
    expect(controller.state().errorMessage).toBeUndefined();
    expect(controller.state().canAutoUpdate).toBe(true);
    expect(controller.state().targetVersion).toBe("0.2.0");
    expect(errors.length).toBeGreaterThanOrEqual(1);
  });

  test("schedules startup check (12s), 4h periodic polling, and 1h-throttled system resume checks", async () => {
    vi.useFakeTimers();
    try {
      let nowMs = 1_700_000_000_000;
      let fetchCalls = 0;
      const controller = new DesktopUpdates({
        userData: root,
        appVersion: "0.2.0",
        isPackaged: true,
        env: {},
        platform: "darwin",
        arch: "arm64",
        openExternal: async () => undefined,
        now: () => nowMs,
        fetchManifest: async () => {
          fetchCalls += 1;
          return { status: 200, bodyText: JSON.stringify(makeManifest({ version: "0.2.0" })) };
        },
      });

      expect(DEFAULT_STARTUP_CHECK_DELAY_MS).toBeGreaterThanOrEqual(10_000);
      expect(DEFAULT_STARTUP_CHECK_DELAY_MS).toBeLessThanOrEqual(15_000);
      expect(PERIODIC_CHECK_INTERVAL_MS).toBe(4 * 60 * 60 * 1000);
      expect(RESUME_CHECK_MIN_INTERVAL_MS).toBe(60 * 60 * 1000);

      const stop = controller.startScheduler();

      // Before startup delay elapses, no check has run.
      await vi.advanceTimersByTimeAsync(DEFAULT_STARTUP_CHECK_DELAY_MS - 1);
      expect(fetchCalls).toBe(0);

      // Startup check fires at 12s.
      nowMs += DEFAULT_STARTUP_CHECK_DELAY_MS;
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchCalls).toBe(1);

      // Resume within 1 hour is throttled.
      nowMs += RESUME_CHECK_MIN_INTERVAL_MS - 1;
      expect(controller.handleSystemResume()).toBe(false);
      expect(fetchCalls).toBe(1);

      // Resume after >= 1 hour triggers a background check.
      nowMs += 1;
      expect(controller.handleSystemResume()).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchCalls).toBe(2);

      // 4-hour periodic poll fires another check.
      nowMs += PERIODIC_CHECK_INTERVAL_MS;
      await vi.advanceTimersByTimeAsync(PERIODIC_CHECK_INTERVAL_MS);
      expect(fetchCalls).toBe(3);

      // Disposing scheduler cancels further periodic polls.
      stop();
      nowMs += PERIODIC_CHECK_INTERVAL_MS;
      await vi.advanceTimersByTimeAsync(PERIODIC_CHECK_INTERVAL_MS);
      expect(fetchCalls).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  test("coordinates explicit install restart, normal-quit silent install, busy/error recovery, and paused rollout cancellation", async () => {
    let manifest = makeManifest({ version: "0.2.0" });
    let quitMode: "busy" | "fail" | "ok" = "busy";
    const quitForUpdate = vi.fn(async (runInstall: () => void | Promise<void>) => {
      if (quitMode === "busy") return false;
      if (quitMode === "fail") throw new Error("restart failed");
      await runInstall();
      return true;
    });
    const adapter: NativeUpdaterAdapter = {
      download: vi.fn(async () => undefined),
      quitAndInstall: vi.fn(async () => undefined),
    };

    const controller = new DesktopUpdates({
      userData: root,
      appVersion: "0.1.0",
      isPackaged: true,
      env: {},
      platform: "darwin",
      arch: "arm64",
      adapter,
      quitForUpdate,
      openExternal: async () => undefined,
      onError: () => undefined,
      fetchManifest: async () => ({ status: 200, bodyText: JSON.stringify(manifest) }),
    });

    expect(controller.hasDownloadedUpdate()).toBe(false);
    expect(await controller.applyDownloadedUpdateOnQuit()).toBe(false);

    await controller.check({ manual: false });
    await vi.waitFor(() => expect(controller.state().status).toBe("downloaded"));
    expect(controller.hasDownloadedUpdate()).toBe(true);

    // Busy quitForUpdate (e.g. normal quit confirmation open) restores downloaded state without an error alert.
    await controller.install();
    expect(controller.state().status).toBe("downloaded");
    expect(controller.state().errorMessage).toBeUndefined();
    expect(adapter.quitAndInstall).not.toHaveBeenCalled();

    // Failed quitForUpdate restores downloaded state with a concise redacted error message.
    quitMode = "fail";
    await controller.install();
    expect(controller.state().status).toBe("downloaded");
    expect(controller.state()).toMatchObject({
      errorMessage: "Could not install the update. Please try again.",
      installFailed: true,
    });
    expect(adapter.quitAndInstall).not.toHaveBeenCalled();

    // A retry clears the error, transitions to installing, and calls quitAndInstall(false, true).
    quitMode = "ok";
    await controller.install();
    expect(controller.state().status).toBe("installing");
    expect(controller.state().errorMessage).toBeUndefined();
    expect(controller.state().installFailed).toBeUndefined();
    expect(adapter.quitAndInstall).toHaveBeenCalledWith({
      isSilent: false,
      isForceRunAfter: true,
    });

    // Separate controller verifies normal-quit silent install (isSilent=true, isForceRunAfter=false),
    // async quitAndInstall failure fallback to false, and emergency pause clearing downloaded state.
    let failSilentInstall = true;
    const quitAdapter: NativeUpdaterAdapter = {
      download: vi.fn(async () => undefined),
      quitAndInstall: vi.fn(async () => {
        if (failSilentInstall) throw new Error("Squirrel.Mac signature failed");
      }),
    };
    const forQuit = new DesktopUpdates({
      userData: root,
      appVersion: "0.1.0",
      isPackaged: true,
      env: {},
      platform: "darwin",
      arch: "arm64",
      adapter: quitAdapter,
      openExternal: async () => undefined,
      onError: () => undefined,
      fetchManifest: async () => ({ status: 200, bodyText: JSON.stringify(manifest) }),
    });
    await forQuit.check({ manual: false });
    await vi.waitFor(() => expect(forQuit.state().status).toBe("downloaded"));
    expect(await forQuit.applyDownloadedUpdateOnQuit()).toBe(false);

    failSilentInstall = false;
    expect(await forQuit.applyDownloadedUpdateOnQuit()).toBe(true);
    expect(quitAdapter.quitAndInstall).toHaveBeenCalledWith({
      isSilent: true,
      isForceRunAfter: false,
    });

    // If manifest becomes paused, downloaded update is cleared so it is not applied on quit.
    manifest = makeManifest({ version: "0.2.0", paused: true });
    const afterPause = await forQuit.check({ manual: false });
    expect(afterPause.status).toBe("up_to_date");
    expect(forQuit.hasDownloadedUpdate()).toBe(false);
    expect(await forQuit.applyDownloadedUpdateOnQuit()).toBe(false);
  });

  test.each([false, true])(
    "silently installs a ready update only while eligible and relaunches when requested (%s)",
    async (relaunch) => {
      let eligible = false;
      const adapter: NativeUpdaterAdapter = {
        download: vi.fn(async () => undefined),
        quitAndInstall: vi.fn(async () => undefined),
      };
      const discard = vi.fn();
      const prepareInstall = vi.fn(async () => {
        eligible = false;
        return discard;
      });
      const controller = new DesktopUpdates({
        userData: root,
        appVersion: "0.1.0",
        isPackaged: true,
        env: {},
        platform: "darwin",
        arch: "arm64",
        adapter,
        openExternal: async () => undefined,
        quitForUpdate: async (install) => {
          await install();
          return true;
        },
        prepareInstall,
        fetchManifest: async () => ({ status: 200, bodyText: JSON.stringify(makeManifest()) }),
      });
      const attempt = () => controller.installSilently(relaunch, () => eligible);

      await attempt();
      await controller.check({ manual: false });
      await vi.waitFor(() => expect(controller.state().status).toBe("downloaded"));
      await attempt();
      expect(prepareInstall).not.toHaveBeenCalled();

      eligible = true;
      await attempt();
      expect(prepareInstall).toHaveBeenCalledWith(
        { version: "0.2.0", releaseNotesUrl: defaultReleaseNotesUrl("0.2.0") },
        relaunch,
      );
      expect(discard).toHaveBeenCalledOnce();
      expect(adapter.quitAndInstall).not.toHaveBeenCalled();
      expect(controller.state().status).toBe("downloaded");

      prepareInstall.mockResolvedValueOnce(discard);
      eligible = true;
      await attempt();
      expect(adapter.quitAndInstall).toHaveBeenCalledExactlyOnceWith({
        isSilent: true,
        isForceRunAfter: relaunch,
      });
    },
  );

  test("preserves downloaded state and actions when a subsequent manual check fails, clearing error on retry", async () => {
    let shouldFail = false;
    const adapter: NativeUpdaterAdapter = {
      download: vi.fn(async () => undefined),
      quitAndInstall: vi.fn(async () => undefined),
    };
    const controller = new DesktopUpdates({
      userData: root,
      appVersion: "0.1.0",
      isPackaged: true,
      env: {},
      platform: "darwin",
      arch: "arm64",
      adapter,
      openExternal: async () => undefined,
      onError: () => undefined,
      fetchManifest: async () => {
        if (shouldFail) throw new Error("ENETUNREACH 192.0.2.1");
        return { status: 200, bodyText: JSON.stringify(makeManifest({ version: "0.2.0" })) };
      },
    });

    await controller.check({ manual: false });
    await vi.waitFor(() => expect(controller.state().status).toBe("downloaded"));
    expect(controller.hasDownloadedUpdate()).toBe(true);

    // Offline manual check fails: keep status=downloaded and installability while exposing redacted errorMessage.
    shouldFail = true;
    const failedCheck = await controller.check({ manual: true });
    expect(failedCheck.status).toBe("downloaded");
    expect(failedCheck.targetVersion).toBe("0.2.0");
    expect(failedCheck.errorMessage).toBe("Could not check for updates. Please try again.");
    expect(failedCheck.errorMessage).not.toContain("192.0.2.1");
    expect(controller.hasDownloadedUpdate()).toBe(true);
    expect(controller.menuItem().label).toBe("Restart to Update (v0.2.0)...");

    // Retrying check once network recovers clears errorMessage and keeps downloaded state.
    shouldFail = false;
    const retried = await controller.check({ manual: true });
    expect(retried.status).toBe("downloaded");
    expect(retried.errorMessage).toBeUndefined();
    expect(controller.hasDownloadedUpdate()).toBe(true);
    expect(await controller.applyDownloadedUpdateOnQuit()).toBe(true);
  });
});
