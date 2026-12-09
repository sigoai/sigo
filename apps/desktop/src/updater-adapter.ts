import electronUpdater, { type AppUpdater } from "electron-updater";

export interface NativeUpdaterProgress {
  readonly percent: number;
  readonly transferredBytes: number;
  readonly totalBytes: number;
}

export interface NativeUpdaterDownloadOptions {
  readonly onProgress?: (progress: NativeUpdaterProgress) => void;
}

export interface NativeUpdaterInstallOptions {
  readonly isSilent: boolean;
  readonly isForceRunAfter: boolean;
}

/**
 * Single thin native installer adapter port (ADR-0049): abstracts only the three native installer
 * actions (download from validated feed URL, progress reporting, and quit-and-install).
 */
export interface NativeUpdaterAdapter {
  download(feedUrl: URL, options?: NativeUpdaterDownloadOptions): Promise<void>;
  quitAndInstall(options: NativeUpdaterInstallOptions): void;
}

function clampProgress(raw: {
  percent: number;
  transferred: number;
  total: number;
}): NativeUpdaterProgress {
  const percent = Number.isFinite(raw.percent) ? Math.min(100, Math.max(0, raw.percent)) : 0;
  const transferredBytes = Number.isFinite(raw.transferred)
    ? Math.max(0, Math.floor(raw.transferred))
    : 0;
  const totalBytes = Number.isFinite(raw.total) ? Math.max(0, Math.floor(raw.total)) : 0;
  return { percent, transferredBytes, totalBytes };
}

/**
 * Production native updater adapter backed by `electron-updater`'s Generic Provider.
 * Lazily resolves `electronUpdater.autoUpdater` so importing this module does not touch Electron APIs.
 */
export function createElectronUpdaterAdapter(
  loadAutoUpdater: () => AppUpdater = () => electronUpdater.autoUpdater,
): NativeUpdaterAdapter {
  return {
    async download(feedUrl: URL, options?: NativeUpdaterDownloadOptions): Promise<void> {
      const updater = loadAutoUpdater();
      updater.autoDownload = false;
      updater.autoInstallOnAppQuit = false;
      updater.setFeedURL({
        provider: "generic",
        url: feedUrl.toString(),
      });

      let settled = false;
      let resolveDownloaded!: () => void;
      let rejectDownloaded!: (error: Error) => void;
      const downloadedPromise = new Promise<void>((resolve, reject) => {
        resolveDownloaded = resolve;
        rejectDownloaded = reject;
      });
      // Prevent unhandled rejection if downloadUpdate() rejects before downloadedPromise is awaited.
      downloadedPromise.catch(() => undefined);

      const onProgress = (info: { percent: number; transferred: number; total: number }) => {
        options?.onProgress?.(clampProgress(info));
      };
      const onDownloaded = () => {
        if (settled) return;
        settled = true;
        resolveDownloaded();
      };
      const onError = (error: Error) => {
        if (settled) return;
        settled = true;
        rejectDownloaded(error instanceof Error ? error : new Error(String(error)));
      };

      updater.on("download-progress", onProgress);
      updater.on("update-downloaded", onDownloaded);
      updater.on("error", onError);

      try {
        const result = await updater.checkForUpdates();
        if (!result?.isUpdateAvailable) {
          throw new Error("No downloadable update available in feed.");
        }
        await Promise.all([updater.downloadUpdate(), downloadedPromise]);
      } finally {
        updater.off("download-progress", onProgress);
        updater.off("update-downloaded", onDownloaded);
        updater.off("error", onError);
      }
    },

    quitAndInstall(options: NativeUpdaterInstallOptions): void {
      const updater = loadAutoUpdater();
      // MacUpdater reads `autoRunAppAfterInstall` instead of the `isForceRunAfter` argument.
      updater.autoRunAppAfterInstall = options.isForceRunAfter;
      updater.quitAndInstall(options.isSilent, options.isForceRunAfter);
    },
  };
}
