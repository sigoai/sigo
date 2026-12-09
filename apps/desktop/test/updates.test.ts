import { mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  compareSemver,
  defaultReleaseNotesUrl,
  resolveFeedUrl,
  resolveUpdateOrigin,
  updateManifestSchema,
  type UpdateManifest,
} from "../src/update-manifest.ts";
import { UPDATE_PREFERENCES_FILENAME } from "../src/update-preferences.ts";
import {
  buildUpdateMenuItem,
  DESKTOP_UPDATE_MENU_ITEM_ID,
  DesktopUpdates,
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
  });
});
