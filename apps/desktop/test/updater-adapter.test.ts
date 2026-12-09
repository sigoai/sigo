import { EventEmitter } from "node:events";

import type { AppUpdater } from "electron-updater";
import { describe, expect, test, vi } from "vitest";

import { createElectronUpdaterAdapter } from "../src/updater-adapter.ts";

class FakeAppUpdater extends EventEmitter {
  autoDownload = true;
  autoInstallOnAppQuit = true;
  autoRunAppAfterInstall = true;

  readonly setFeedURL = vi.fn();
  readonly checkForUpdates = vi.fn();
  readonly downloadUpdate = vi.fn();
  readonly quitAndInstall = vi.fn();
}

describe("createElectronUpdaterAdapter", () => {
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

    const adapter = createElectronUpdaterAdapter(() => fake as unknown as AppUpdater);
    const seen: { percent: number; transferredBytes: number; totalBytes: number }[] = [];

    await adapter.download(new URL("https://updates.sigo.sh/releases/v0.2.0/"), {
      onProgress: (progress) => seen.push(progress),
    });

    expect(fake.autoDownload).toBe(false);
    expect(fake.autoInstallOnAppQuit).toBe(false);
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

  test("rejects and removes listeners when feed reports no update or download fails", async () => {
    const fake = new FakeAppUpdater();
    fake.checkForUpdates.mockResolvedValue(null);
    const adapter = createElectronUpdaterAdapter(() => fake as unknown as AppUpdater);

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

  test("synchronizes autoRunAppAfterInstall with isForceRunAfter before calling quitAndInstall", () => {
    const fake = new FakeAppUpdater();
    const adapter = createElectronUpdaterAdapter(() => fake as unknown as AppUpdater);

    adapter.quitAndInstall({ isSilent: false, isForceRunAfter: true });
    expect(fake.autoRunAppAfterInstall).toBe(true);
    expect(fake.quitAndInstall).toHaveBeenNthCalledWith(1, false, true);

    adapter.quitAndInstall({ isSilent: true, isForceRunAfter: false });
    expect(fake.autoRunAppAfterInstall).toBe(false);
    expect(fake.quitAndInstall).toHaveBeenNthCalledWith(2, true, false);
  });
});
