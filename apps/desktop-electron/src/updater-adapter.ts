import electronUpdater, { type AppUpdater } from "electron-updater";

const DEFAULT_INSTALL_TIMEOUT_MS = 30_000;
const FALLBACK_UPDATER_CACHE_DIR = "sigo-updater";
const STRIPPED_TELEMETRY_HEADERS = new Set(["x-user-staging-id"]);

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
 * Single thin native installer adapter port (ADR-0051): abstracts only the three native installer
 * actions (download from validated feed URL, progress reporting, and quit-and-install).
 */
export interface NativeUpdaterAdapter {
  download(feedUrl: URL, options?: NativeUpdaterDownloadOptions): Promise<void>;
  quitAndInstall(options: NativeUpdaterInstallOptions): Promise<void>;
}

export interface ElectronUpdaterAdapterOptions {
  readonly loadAutoUpdater?: () => AppUpdater;
  /** Enable `forceDevUpdateConfig` when an explicit `SIGO_UPDATES_URL` override is active in unpackaged builds. */
  readonly allowUnpackaged?: boolean;
  /** Bounded wait for Squirrel.Mac async verification/handoff during `quitAndInstall`. */
  readonly installTimeoutMs?: number;
}

interface NativeUpdaterEmitter {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  off?(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
  listenerCount(event: string): number;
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

function isNativeUpdaterEmitter(value: unknown): value is NativeUpdaterEmitter {
  if (typeof value !== "object" || value === null) return false;
  return (
    typeof Reflect.get(value, "on") === "function" &&
    typeof Reflect.get(value, "listenerCount") === "function" &&
    (typeof Reflect.get(value, "off") === "function" ||
      typeof Reflect.get(value, "removeListener") === "function")
  );
}

function readNativeUpdater(updater: AppUpdater): NativeUpdaterEmitter | undefined {
  const candidate: unknown = Reflect.get(updater, "nativeUpdater");
  return isNativeUpdaterEmitter(candidate) ? candidate : undefined;
}

function detachListener(
  emitter: NativeUpdaterEmitter,
  event: string,
  listener: (...args: unknown[]) => void,
): void {
  if (typeof emitter.off === "function") {
    emitter.off(event, listener);
  } else {
    emitter.removeListener?.(event, listener);
  }
}

function isEnoent(error: unknown): boolean {
  return typeof error === "object" && error !== null && Reflect.get(error, "code") === "ENOENT";
}

const hardenedUpdaters = new WeakSet<AppUpdater>();

/**
 * Configures an `electron-updater` instance for zero-telemetry anonymous downloads (ADR-0051):
 * suppresses `userData/.updaterId` generation, strips `x-user-staging-id` from all HTTP headers,
 * disables staging-ID rollout checks, and falls back cleanly when `app-update.yml` /
 * `dev-app-update.yml` is absent on disk.
 */
function configureUpdater(updater: AppUpdater, allowUnpackaged: boolean): void {
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.isUserWithinRollout = () => true;
  if (allowUnpackaged) {
    updater.forceDevUpdateConfig = true;
  }

  if (hardenedUpdaters.has(updater)) return;
  hardenedUpdaters.add(updater);

  // Never read or create `userData/.updaterId` (electron-updater's persistent staging user UUID).
  Reflect.set(updater, "stagingUserIdPromise", { value: Promise.resolve("") });
  Reflect.set(updater, "getOrCreateStagingUserId", async () => "");

  // Strip `x-user-staging-id` and any other staging telemetry headers before passing headers to providers.
  Reflect.set(updater, "computeFinalHeaders", (headers: Record<string, string>) => {
    const clean: Record<string, string> = {};
    for (const [key, value] of Object.entries(headers)) {
      if (STRIPPED_TELEMETRY_HEADERS.has(key.toLowerCase())) continue;
      clean[key] = value;
    }
    if (updater.requestHeaders != null) {
      for (const [key, value] of Object.entries(updater.requestHeaders)) {
        if (STRIPPED_TELEMETRY_HEADERS.has(key.toLowerCase())) continue;
        if (value !== undefined) clean[key] = String(value);
      }
    }
    return clean;
  });

  // `setFeedURL` bypasses config-on-disk for feed resolution, but `getOrCreateDownloadHelper()` still
  // reads `configOnDisk.value.updaterCacheDirName`; fall back when no YAML exists (e.g. unpackaged overrides).
  const originalLoadUpdateConfig: unknown = Reflect.get(updater, "loadUpdateConfig");
  if (typeof originalLoadUpdateConfig === "function") {
    Reflect.set(updater, "loadUpdateConfig", async () => {
      try {
        return await (originalLoadUpdateConfig as () => Promise<unknown>).call(updater);
      } catch (error: unknown) {
        if (isEnoent(error)) {
          return { updaterCacheDirName: FALLBACK_UPDATER_CACHE_DIR };
        }
        throw error;
      }
    });
  }
}

/**
 * Production native updater adapter backed by `electron-updater`'s Generic Provider.
 * Lazily resolves `electronUpdater.autoUpdater` so importing this module does not touch Electron APIs.
 */
export function createElectronUpdaterAdapter(
  options: ElectronUpdaterAdapterOptions = {},
): NativeUpdaterAdapter {
  const loadAutoUpdater = options.loadAutoUpdater ?? (() => electronUpdater.autoUpdater);
  const allowUnpackaged = options.allowUnpackaged === true;
  const installTimeoutMs = options.installTimeoutMs ?? DEFAULT_INSTALL_TIMEOUT_MS;

  return {
    async download(feedUrl: URL, downloadOptions?: NativeUpdaterDownloadOptions): Promise<void> {
      const updater = loadAutoUpdater();
      configureUpdater(updater, allowUnpackaged);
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
        downloadOptions?.onProgress?.(clampProgress(info));
      };
      const onDownloaded = () => {
        if (settled) return;
        settled = true;
        resolveDownloaded();
      };
      const onError = (error: unknown) => {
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

    async quitAndInstall(installOptions: NativeUpdaterInstallOptions): Promise<void> {
      const updater = loadAutoUpdater();
      const nativeUpdater = readNativeUpdater(updater);
      // MacUpdater reads `autoRunAppAfterInstall` instead of the `isForceRunAfter` argument.
      updater.autoRunAppAfterInstall = installOptions.isForceRunAfter;

      let syncError: Error | undefined;
      let onAsyncError: ((error: Error) => void) | undefined;

      const onError = (error: unknown) => {
        const normalized = error instanceof Error ? error : new Error(String(error));
        if (onAsyncError) {
          onAsyncError(normalized);
        } else if (!syncError) {
          syncError = normalized;
        }
      };

      updater.on("error", onError);
      if (nativeUpdater) nativeUpdater.on("error", onError);

      const beforeNativeListeners = nativeUpdater
        ? nativeUpdater.listenerCount("update-downloaded")
        : 0;

      try {
        updater.quitAndInstall(installOptions.isSilent, installOptions.isForceRunAfter);
      } catch (error: unknown) {
        updater.off("error", onError);
        if (nativeUpdater) detachListener(nativeUpdater, "error", onError);
        throw error instanceof Error ? error : new Error(String(error));
      }

      if (syncError) {
        updater.off("error", onError);
        if (nativeUpdater) detachListener(nativeUpdater, "error", onError);
        throw syncError;
      }

      const afterNativeListeners = nativeUpdater
        ? nativeUpdater.listenerCount("update-downloaded")
        : 0;
      const awaitingSquirrel =
        nativeUpdater !== undefined &&
        afterNativeListeners > beforeNativeListeners &&
        Reflect.get(updater, "squirrelDownloadedUpdate") !== true;

      if (!awaitingSquirrel) {
        updater.off("error", onError);
        if (nativeUpdater) detachListener(nativeUpdater, "error", onError);
        return;
      }

      // MacUpdater with `autoInstallOnAppQuit = false` kicks off `nativeUpdater.checkForUpdates()`
      // asynchronously on quitAndInstall; keep error/completion listeners attached and bounded so
      // Squirrel.Mac signature or unpack failures surface cleanly instead of hanging forever.
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;

        const cleanup = () => {
          if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
          }
          updater.off("error", onError);
          detachListener(nativeUpdater, "error", onError);
          detachListener(nativeUpdater, "update-downloaded", onNativeDownloaded);
          detachListener(nativeUpdater, "update-not-available", onNotAvailable);
        };

        const finishResolve = () => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve();
        };

        const finishReject = (error: Error) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(error);
        };

        const onNativeDownloaded = () => finishResolve();
        const onNotAvailable = () =>
          finishReject(new Error("Native updater did not receive the downloaded update."));

        onAsyncError = finishReject;
        nativeUpdater.on("update-downloaded", onNativeDownloaded);
        nativeUpdater.on("update-not-available", onNotAvailable);

        timer = setTimeout(() => {
          finishReject(new Error("Timed out waiting for native updater to install update."));
        }, installTimeoutMs);
      });
    },
  };
}
