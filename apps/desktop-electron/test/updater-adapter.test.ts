import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AppUpdater } from "electron-updater";
import { afterEach, describe, expect, test, vi } from "vitest";

import { createElectronUpdaterAdapter } from "../src/updater-adapter.ts";

interface TestAppAdapter {
  readonly version: string;
  readonly name: string;
  readonly isPackaged: boolean;
  readonly appUpdateConfigPath: string;
  readonly userDataPath: string;
  readonly baseCachePath: string;
  whenReady(): Promise<void>;
  quit(): void;
  relaunch(): void;
  onQuit(handler: (exitCode: number) => void): void;
}

class FakeAppUpdater extends EventEmitter {
  autoDownload = true;
  autoInstallOnAppQuit = true;
  autoRunAppAfterInstall = true;
  forceDevUpdateConfig = false;
  requestHeaders: Record<string, string> | null = null;
  isUserWithinRollout: ((info: unknown) => boolean) | undefined;

  readonly setFeedURL = vi.fn();
  readonly checkForUpdates = vi.fn();
  readonly downloadUpdate = vi.fn();
  readonly quitAndInstall = vi.fn();
}

class FakeMacAppUpdater extends FakeAppUpdater {
  readonly nativeUpdater = new EventEmitter();
  squirrelDownloadedUpdate = false;
  handleUpdateDownloadedCalls = 0;

  constructor() {
    super();
    this.nativeUpdater.on("error", (error: unknown) => {
      this.emit("error", error);
    });
    this.nativeUpdater.on("update-downloaded", () => {
      this.squirrelDownloadedUpdate = true;
    });
    this.quitAndInstall.mockImplementation(() => {
      if (this.squirrelDownloadedUpdate) {
        this.handleUpdateDownloadedCalls += 1;
        return;
      }
      this.nativeUpdater.on("update-downloaded", () => {
        this.handleUpdateDownloadedCalls += 1;
      });
    });
  }
}

/** Real AppUpdater subclass with an in-memory HTTP executor to prove zero-telemetry & unpackaged behavior. */
class TestableRealAppUpdater extends AppUpdater {
  readonly capturedHeaders: Array<Record<string, unknown>> = [];

  constructor(appAdapter: TestAppAdapter) {
    super(null, appAdapter);
    this.logger = null;
    Reflect.set(this, "httpExecutor", {
      request: async (options: { headers?: Record<string, unknown> }) => {
        this.capturedHeaders.push({ ...options.headers });
        return [
          "version: 0.2.0",
          "files:",
          "  - url: Sigo-0.2.0-mac-arm64.zip",
          "    sha512: fakehash==",
          "    size: 1234",
          "path: Sigo-0.2.0-mac-arm64.zip",
          "sha512: fakehash==",
          "releaseDate: '2026-12-09T12:00:00.000Z'",
        ].join("\n");
      },
    });
  }

  protected override async doDownloadUpdate(): Promise<{ readonly updateFile: string }> {
    this.dispatchUpdateDownloaded({
      version: "0.2.0",
      files: [],
      path: "Sigo-0.2.0-mac-arm64.zip",
      sha512: "fakehash==",
      releaseDate: "2026-12-09T12:00:00.000Z",
      downloadedFile: "/tmp/Sigo-0.2.0-mac-arm64.zip",
    });
    return { updateFile: "/tmp/Sigo-0.2.0-mac-arm64.zip" };
  }

  override quitAndInstall(): void {
    // No-op in unit test subclass.
  }
}

describe("createElectronUpdaterAdapter", () => {
  let tempDir: string | undefined;

  afterEach(() => {
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = undefined;
    }
  });

  test("configures Generic Provider, forwards clamped download progress, resolves on update-downloaded, and cleans up listeners", async () => {
    const fake = new FakeAppUpdater();
    fake.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true });
    fake.downloadUpdate.mockImplementation(async () => {
      fake.emit("download-progress", { percent: -5, transferred: -10, total: 1000 });
      fake.emit("download-progress", { percent: 42.6, transferred: 426, total: 1000 });
      fake.emit("download-progress", { percent: 120, transferred: 1000, total: 1000 });
      fake.emit("update-downloaded", { version: "0.2.0" });
      return ["/tmp/Sigo-0.2.0.zip"];
    });

    const adapter = createElectronUpdaterAdapter({
      loadAutoUpdater: () => fake as unknown as AppUpdater,
    });
    const seen: { percent: number; transferredBytes: number; totalBytes: number }[] = [];

    await adapter.download(new URL("https://updates.sigo.sh/releases/v0.2.0/"), {
      onProgress: (progress) => seen.push(progress),
    });

    expect(fake.autoDownload).toBe(false);
    expect(fake.autoInstallOnAppQuit).toBe(false);
    expect(fake.forceDevUpdateConfig).toBe(false);
    expect(fake.setFeedURL).toHaveBeenCalledWith({
      provider: "generic",
      url: "https://updates.sigo.sh/releases/v0.2.0/",
    });
    expect(fake.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(fake.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([
      { percent: 0, transferredBytes: 0, totalBytes: 1000 },
      { percent: 42.6, transferredBytes: 426, totalBytes: 1000 },
      { percent: 100, transferredBytes: 1000, totalBytes: 1000 },
    ]);
    expect(fake.listenerCount("download-progress")).toBe(0);
    expect(fake.listenerCount("update-downloaded")).toBe(0);
    expect(fake.listenerCount("error")).toBe(0);
  });

  test("suppresses userData/.updaterId and x-user-staging-id on real AppUpdater and enables forceDevUpdateConfig when allowUnpackaged is set", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "sigo-updater-adapter-"));
    const userDataPath = join(tempDir, "userData");
    const appAdapter: TestAppAdapter = {
      version: "0.1.0",
      name: "Sigo",
      isPackaged: false,
      appUpdateConfigPath: join(tempDir, "missing-dev-app-update.yml"),
      userDataPath,
      baseCachePath: join(tempDir, "cache"),
      whenReady: async () => undefined,
      quit: () => undefined,
      relaunch: () => undefined,
      onQuit: () => undefined,
    };

    const realUpdater = new TestableRealAppUpdater(appAdapter);
    const adapter = createElectronUpdaterAdapter({
      loadAutoUpdater: () => realUpdater,
      allowUnpackaged: true,
    });

    await adapter.download(new URL("http://127.0.0.1:4321/releases/v0.2.0/"));

    expect(realUpdater.forceDevUpdateConfig).toBe(true);
    expect(existsSync(join(userDataPath, ".updaterId"))).toBe(false);
    expect(realUpdater.capturedHeaders).toHaveLength(1);
    const headerKeys = Object.keys(realUpdater.capturedHeaders[0] ?? {}).map((key) =>
      key.toLowerCase(),
    );
    expect(headerKeys).not.toContain("x-user-staging-id");

    // Missing dev-app-update.yml falls back cleanly instead of throwing ENOENT.
    const loadUpdateConfig = Reflect.get(realUpdater, "loadUpdateConfig") as () => Promise<{
      updaterCacheDirName: string;
    }>;
    await expect(loadUpdateConfig()).resolves.toEqual({ updaterCacheDirName: "sigo-updater" });
  });

  test("rejects and removes listeners when feed reports no update or download fails", async () => {
    const fake = new FakeAppUpdater();
    fake.checkForUpdates.mockResolvedValue(null);
    const adapter = createElectronUpdaterAdapter({
      loadAutoUpdater: () => fake as unknown as AppUpdater,
    });

    await expect(
      adapter.download(new URL("https://updates.sigo.sh/releases/v0.2.0/")),
    ).rejects.toThrow("No downloadable update available in feed.");
    expect(fake.downloadUpdate).not.toHaveBeenCalled();
    expect(fake.listenerCount("error")).toBe(0);

    fake.checkForUpdates.mockResolvedValue({ isUpdateAvailable: true });
    fake.downloadUpdate.mockImplementation(async () => {
      fake.emit("error", new Error("checksum mismatch"));
      return [];
    });
    await expect(
      adapter.download(new URL("https://updates.sigo.sh/releases/v0.2.0/")),
    ).rejects.toThrow("checksum mismatch");
    expect(fake.listenerCount("download-progress")).toBe(0);
    expect(fake.listenerCount("update-downloaded")).toBe(0);
    expect(fake.listenerCount("error")).toBe(0);
  });

  test("synchronizes autoRunAppAfterInstall and rejects when BaseUpdater emits a synchronous error during quitAndInstall", async () => {
    const fake = new FakeAppUpdater();
    const adapter = createElectronUpdaterAdapter({
      loadAutoUpdater: () => fake as unknown as AppUpdater,
    });

    await adapter.quitAndInstall({ isSilent: false, isForceRunAfter: true });
    expect(fake.autoRunAppAfterInstall).toBe(true);
    expect(fake.quitAndInstall).toHaveBeenNthCalledWith(1, false, true);

    await adapter.quitAndInstall({ isSilent: true, isForceRunAfter: false });
    expect(fake.autoRunAppAfterInstall).toBe(false);
    expect(fake.quitAndInstall).toHaveBeenNthCalledWith(2, true, false);

    // BaseUpdater.install() catches doInstall() errors and emits "error" without throwing.
    fake.quitAndInstall.mockImplementationOnce(() => {
      fake.emit("error", new Error("EACCES renaming AppImage"));
    });
    await expect(
      adapter.quitAndInstall({ isSilent: true, isForceRunAfter: false }),
    ).rejects.toThrow("EACCES renaming AppImage");
    expect(fake.listenerCount("error")).toBe(0);
  });

  test("awaits MacUpdater Squirrel.Mac async handoff and surfaces async signature errors or timeouts cleanly", async () => {
    // 1) Async Squirrel.Mac success resolves after nativeUpdater emits update-downloaded.
    const macSuccess = new FakeMacAppUpdater();
    const successAdapter = createElectronUpdaterAdapter({
      loadAutoUpdater: () => macSuccess as unknown as AppUpdater,
      installTimeoutMs: 500,
    });

    const installPromise = successAdapter.quitAndInstall({
      isSilent: false,
      isForceRunAfter: true,
    });
    let resolved = false;
    void installPromise.then(() => {
      resolved = true;
    });
    await Promise.resolve();
    expect(resolved).toBe(false);

    macSuccess.nativeUpdater.emit("update-downloaded");
    await installPromise;
    expect(macSuccess.handleUpdateDownloadedCalls).toBe(1);
    expect(macSuccess.listenerCount("error")).toBe(0);

    // 2) Async Squirrel.Mac error rejects immediately so install() and normal quit never hang.
    const macFail = new FakeMacAppUpdater();
    const failAdapter = createElectronUpdaterAdapter({
      loadAutoUpdater: () => macFail as unknown as AppUpdater,
      installTimeoutMs: 500,
    });

    const failPromise = failAdapter.quitAndInstall({ isSilent: true, isForceRunAfter: false });
    queueMicrotask(() => {
      macFail.nativeUpdater.emit("error", new Error("Code signature invalid"));
    });
    await expect(failPromise).rejects.toThrow("Code signature invalid");
    expect(macFail.listenerCount("error")).toBe(0);

    // 3) Bounded timeout rejects if Squirrel.Mac stalls without emitting error or update-downloaded.
    const macHang = new FakeMacAppUpdater();
    const hangAdapter = createElectronUpdaterAdapter({
      loadAutoUpdater: () => macHang as unknown as AppUpdater,
      installTimeoutMs: 25,
    });

    await expect(
      hangAdapter.quitAndInstall({ isSilent: true, isForceRunAfter: false }),
    ).rejects.toThrow("Timed out waiting for native updater to install update.");
    expect(macHang.listenerCount("error")).toBe(0);
  });
});
