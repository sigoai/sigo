import { join } from "node:path";

import type { MenuItemConstructorOptions } from "electron";
import { z } from "zod";

import {
  fetchDefaultManifest,
  type ManifestFetcher,
  type ManifestFetchResult,
} from "./update-fetch.ts";
import {
  buildUpdateMenuItem,
  DESKTOP_UPDATE_MENU_ITEM_ID,
  desktopUpdateProgressSchema,
  desktopUpdateSnapshotSchema,
  desktopUpdateStatusSchema,
  updateChannels,
  type DesktopUpdateProgress,
  type DesktopUpdateSnapshot,
  type DesktopUpdateStatus,
  type UpdateMenuActions,
} from "./update-ipc.ts";
import {
  compareSemver,
  isAllowedReleaseLink,
  parseSemver,
  resolveFeedUrl,
  resolveManifestUrl,
  resolvePlatformKey,
  resolveUpdateOrigin,
  semverSchema,
  updateManifestSchema,
  type UpdateManifest,
  type UpdatePlatformKey,
} from "./update-manifest.ts";
import {
  readUpdatePreferences,
  UPDATE_PREFERENCES_FILENAME,
  writeUpdatePreferences,
  type UpdatePreferences,
} from "./update-preferences.ts";
import type { NativeUpdaterAdapter, NativeUpdaterProgress } from "./updater-adapter.ts";

export {
  buildUpdateMenuItem,
  DESKTOP_UPDATE_MENU_ITEM_ID,
  desktopUpdateProgressSchema,
  desktopUpdateSnapshotSchema,
  desktopUpdateStatusSchema,
  updateChannels,
  type DesktopUpdateProgress,
  type DesktopUpdateSnapshot,
  type DesktopUpdateStatus,
  type ManifestFetcher,
  type ManifestFetchResult,
  type UpdateMenuActions,
};

const MANIFEST_TIMEOUT_MS = 15_000;
/** Delay before the first background startup update check (10-15s window per ADR-0051). */
export const DEFAULT_STARTUP_CHECK_DELAY_MS = 12_000;
/** Periodic background update polling interval (4 hours). */
export const PERIODIC_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
/** Minimum elapsed time since the last completed check before system resume triggers a catch-up check (1 hour). */
export const RESUME_CHECK_MIN_INTERVAL_MS = 60 * 60 * 1000;
const GENERIC_CHECK_ERROR = "Could not check for updates. Please try again.";
const GENERIC_DOWNLOAD_ERROR = "Could not download the update. Please try again.";
const GENERIC_INSTALL_ERROR = "Could not install the update. Please try again.";

export interface UpdateSchedulerOptions {
  readonly startupDelayMs?: number;
  readonly pollIntervalMs?: number;
}

export interface DownloadedDesktopUpdate {
  readonly version: string;
  readonly releaseNotesUrl?: string;
}

export interface DesktopUpdatesOptions {
  readonly userData: string;
  readonly appVersion: string;
  readonly isPackaged: boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  readonly adapter?: NativeUpdaterAdapter;
  readonly quitForUpdate?: (install: () => void | Promise<void>) => Promise<boolean>;
  readonly prepareInstall?: (
    update: DownloadedDesktopUpdate,
    relaunch: boolean,
  ) => Promise<() => void>;
  readonly openExternal: (url: string) => Promise<void>;
  readonly onChange?: (snapshot: DesktopUpdateSnapshot) => void;
  readonly onError?: (message: string, cause?: unknown) => void;
  readonly fetchManifest?: ManifestFetcher;
  readonly now?: () => number;
}

/** Resolves the effective application version, honoring `SIGO_TEST_APP_VERSION` only in unpackaged builds. */
export function resolveAppVersion(
  rawVersion: string,
  isPackaged: boolean,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (isPackaged) return rawVersion;
  const override = env.SIGO_TEST_APP_VERSION?.trim();
  if (!override) return rawVersion;
  return parseSemver(override) ? override : rawVersion;
}

/** Reads an unpackaged-only startup check delay override for deterministic Desktop E2E tests. */
export function resolveStartupCheckDelayMs(
  isPackaged: boolean,
  env: NodeJS.ProcessEnv = process.env,
): number {
  if (isPackaged) return DEFAULT_STARTUP_CHECK_DELAY_MS;
  const raw = env.SIGO_TEST_UPDATE_STARTUP_DELAY_MS?.trim();
  if (!raw) return DEFAULT_STARTUP_CHECK_DELAY_MS;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 60_000
    ? parsed
    : DEFAULT_STARTUP_CHECK_DELAY_MS;
}

function runtimeSupportsAutoUpdate(
  platformKey: UpdatePlatformKey | undefined,
  env: NodeJS.ProcessEnv,
): boolean {
  if (!platformKey) return false;
  if (platformKey === "darwin-arm64" || platformKey === "darwin-x64") return true;
  if (platformKey === "linux-x64" || platformKey === "linux-arm64") {
    return Boolean(env.APPIMAGE?.trim());
  }
  // Windows remains manual until Authenticode code signing is configured (ADR-0051).
  return false;
}

function cloneSnapshot(snapshot: DesktopUpdateSnapshot): DesktopUpdateSnapshot {
  return {
    ...snapshot,
    ...(snapshot.progress && { progress: { ...snapshot.progress } }),
  };
}

function stripTransientFields(
  snapshot: DesktopUpdateSnapshot,
): Omit<DesktopUpdateSnapshot, "errorMessage" | "installFailed" | "manualCheck"> {
  const {
    errorMessage: _ignoredError,
    installFailed: _ignoredFailure,
    manualCheck: _ignoredManual,
    ...rest
  } = snapshot;
  return rest;
}

/**
 * Main-process Desktop update controller (ADR-0051): owns manifest checking, platform capability
 * evaluation, concurrent check deduplication, error redaction, and `userData/update-preferences.json`.
 */
export class DesktopUpdates {
  readonly #prefsFile: string;
  readonly #origin: URL | undefined;
  readonly #platformKey: UpdatePlatformKey | undefined;
  readonly #runtimeCanAutoUpdate: boolean;
  readonly #adapter: NativeUpdaterAdapter | undefined;
  readonly #quitForUpdate: ((install: () => void | Promise<void>) => Promise<boolean>) | undefined;
  readonly #prepareInstall: DesktopUpdatesOptions["prepareInstall"];
  readonly #openExternal: (url: string) => Promise<void>;
  readonly #onChange: ((snapshot: DesktopUpdateSnapshot) => void) | undefined;
  readonly #onError: (message: string, cause?: unknown) => void;
  readonly #fetchManifest: ManifestFetcher;
  readonly #now: () => number;

  #preferences: UpdatePreferences;
  #snapshot: DesktopUpdateSnapshot;
  #resolvedFeedUrl: URL | undefined;
  #downloadedVersion: string | undefined;
  #lastCompletedCheckAt: number | undefined;
  #inFlightCheck: Promise<DesktopUpdateSnapshot> | undefined;
  #inFlightManual = false;
  #inFlightDownload: Promise<DesktopUpdateSnapshot> | undefined;
  #inFlightDownloadManual = false;
  #preparingInstall = false;

  constructor(options: DesktopUpdatesOptions) {
    const env = options.env ?? process.env;
    const platform = options.platform ?? process.platform;
    const arch = options.arch ?? process.arch;

    this.#prefsFile = join(options.userData, UPDATE_PREFERENCES_FILENAME);
    this.#preferences = readUpdatePreferences(this.#prefsFile);
    this.#platformKey = resolvePlatformKey(platform, arch);
    this.#runtimeCanAutoUpdate = runtimeSupportsAutoUpdate(this.#platformKey, env);
    this.#adapter = options.adapter;
    this.#quitForUpdate = options.quitForUpdate;
    this.#prepareInstall = options.prepareInstall;
    this.#openExternal = options.openExternal;
    this.#onChange = options.onChange;
    this.#onError = options.onError ?? ((message, cause) => console.error(message, cause));
    this.#fetchManifest = options.fetchManifest ?? fetchDefaultManifest;
    this.#now = options.now ?? (() => Date.now());

    const currentVersion = resolveAppVersion(options.appVersion, options.isPackaged, env);
    const disabledByEnv = env.SIGO_DISABLE_AUTO_UPDATE?.trim() === "1";
    const resolved = resolveUpdateOrigin(env.SIGO_UPDATES_URL);
    if (!resolved) {
      this.#onError("Desktop auto-update disabled: invalid SIGO_UPDATES_URL.");
    }
    const enabled =
      !disabledByEnv && resolved !== undefined && (options.isPackaged || resolved.isOverride);

    this.#origin = enabled ? resolved.origin : undefined;
    this.#snapshot = this.#withPreferences({
      status: enabled ? "idle" : "disabled",
      currentVersion,
      required: false,
      canAutoUpdate: enabled ? this.#runtimeCanAutoUpdate : false,
    });
  }

  state(): DesktopUpdateSnapshot {
    return cloneSnapshot(this.#snapshot);
  }

  /** Returns the validated same-origin immutable feed URL from the latest applicable manifest. */
  resolvedFeedUrl(): URL | undefined {
    return this.#resolvedFeedUrl ? new URL(this.#resolvedFeedUrl.href) : undefined;
  }

  /** Returns true when a verified update has finished downloading and is ready to install. */
  hasDownloadedUpdate(): boolean {
    return (
      this.#snapshot.status === "downloaded" &&
      this.#downloadedVersion !== undefined &&
      this.#adapter !== undefined
    );
  }

  /** Builds the current `Sigo` application menu item descriptor bound to this controller's actions. */
  menuItem(): MenuItemConstructorOptions {
    return buildUpdateMenuItem(this.#snapshot, {
      check: () => void this.check({ manual: true }),
      download: () => void this.download(),
      install: () => void this.install(),
      openDownloadPage: () => void this.openDownloadPage(),
    });
  }

  /** Schedules one background startup check when updates are enabled; returns a cancel function. */
  scheduleStartupCheck(delayMs = DEFAULT_STARTUP_CHECK_DELAY_MS): () => void {
    if (this.#snapshot.status === "disabled") return () => undefined;
    const timer = setTimeout(() => {
      void this.check({ manual: false });
    }, delayMs);
    timer.unref();
    return () => clearTimeout(timer);
  }

  /**
   * Starts background startup + periodic 4-hour update checks when updates are enabled.
   * Returns a cleanup function that cancels all timers.
   */
  startScheduler(options?: UpdateSchedulerOptions): () => void {
    if (this.#snapshot.status === "disabled") return () => undefined;
    const stopStartup = this.scheduleStartupCheck(
      options?.startupDelayMs ?? DEFAULT_STARTUP_CHECK_DELAY_MS,
    );
    const pollIntervalMs = options?.pollIntervalMs ?? PERIODIC_CHECK_INTERVAL_MS;
    const poll = setInterval(() => {
      void this.check({ manual: false });
    }, pollIntervalMs);
    poll.unref();
    return () => {
      stopStartup();
      clearInterval(poll);
    };
  }

  /**
   * Triggers a background catch-up check after system wake/resume if at least 1 hour has elapsed
   * since the last completed check. Returns true when a check was started.
   */
  handleSystemResume(): boolean {
    if (
      this.#snapshot.status === "disabled" ||
      this.#snapshot.status === "checking" ||
      this.#snapshot.status === "downloading" ||
      this.#snapshot.status === "installing" ||
      this.#inFlightCheck !== undefined
    ) {
      return false;
    }
    if (
      this.#lastCompletedCheckAt !== undefined &&
      this.#now() - this.#lastCompletedCheckAt < RESUME_CHECK_MIN_INTERVAL_MS
    ) {
      return false;
    }
    void this.check({ manual: false });
    return true;
  }

  /**
   * Checks `stable/manifest.json` for updates. Concurrent calls reuse the active check; a manual
   * caller joining a background check upgrades error visibility so manual checks never fail silently.
   */
  check(options?: { manual?: boolean }): Promise<DesktopUpdateSnapshot> {
    const manual = options?.manual ?? false;
    if (
      this.#snapshot.status === "disabled" ||
      this.#snapshot.status === "downloading" ||
      this.#snapshot.status === "installing" ||
      !this.#origin
    ) {
      return Promise.resolve(this.state());
    }
    if (this.#inFlightCheck) {
      if (manual && !this.#inFlightManual) {
        this.#inFlightManual = true;
        this.#setSnapshot({ ...this.#snapshot, manualCheck: true });
      }
      return this.#inFlightCheck;
    }

    const previous = cloneSnapshot(this.#snapshot);
    this.#inFlightManual = manual;
    this.#setSnapshot({
      ...stripTransientFields(previous),
      status: "checking",
      manualCheck: manual,
    });

    const run = this.#performCheck(this.#origin, previous).finally(() => {
      this.#inFlightCheck = undefined;
      this.#inFlightManual = false;
    });
    this.#inFlightCheck = run;
    return run;
  }

  /** Starts an explicit user-triggered in-app download when the platform supports auto-update. */
  download(): Promise<DesktopUpdateSnapshot> {
    if (
      this.#snapshot.status === "disabled" ||
      this.#snapshot.status === "downloaded" ||
      this.#snapshot.status === "installing"
    ) {
      return Promise.resolve(this.state());
    }
    if (this.#inFlightDownload) {
      this.#inFlightDownloadManual = true;
      return this.#inFlightDownload;
    }
    if (
      !this.#adapter ||
      !this.#resolvedFeedUrl ||
      !this.#snapshot.canAutoUpdate ||
      !this.#snapshot.targetVersion
    ) {
      return Promise.resolve(this.state());
    }
    const { progress: _ignoredProgress, ...rest } = stripTransientFields(this.#snapshot);
    const fallback = this.#withPreferences({
      ...rest,
      status: "available_manual",
    });
    return this.#startDownload(fallback, this.#resolvedFeedUrl, { manual: true });
  }

  /** Explicit restart, preserving the current window for the new version. */
  install(): Promise<void> {
    return this.#install(false, true, () => true);
  }

  /** Silent restart while the caller's window and idle policy still permits it. */
  installSilently(relaunch: boolean, eligible: () => boolean): Promise<void> {
    return this.#install(
      true,
      relaunch,
      () => this.#preferences.autoDownload && !this.#snapshot.installFailed && eligible(),
    );
  }

  #downloaded(): DownloadedDesktopUpdate | undefined {
    if (!this.hasDownloadedUpdate() || !this.#downloadedVersion) return;
    const { releaseNotesUrl } = this.#snapshot;
    return {
      version: this.#downloadedVersion,
      ...(releaseNotesUrl && { releaseNotesUrl }),
    };
  }

  async #install(isSilent: boolean, relaunch: boolean, eligible: () => boolean): Promise<void> {
    const update = this.#downloaded();
    if (!update || !this.#quitForUpdate || !this.#adapter || this.#preparingInstall || !eligible())
      return;
    const previous = cloneSnapshot(this.#snapshot);
    const cleanPrevious = stripTransientFields(previous);
    const adapter = this.#adapter;
    this.#preparingInstall = true;
    let started = false;
    let discard: (() => void) | undefined;
    try {
      discard = await this.#prepareInstall?.(update, relaunch);
      if (!eligible() || this.#downloaded()?.version !== update.version) return;
      this.#setSnapshot({ ...cleanPrevious, status: "installing" });
      started = await this.#quitForUpdate(() =>
        adapter.quitAndInstall({ isSilent, isForceRunAfter: relaunch }),
      );
      if (!started) {
        // Another quit/confirmation flow is already pending; immediately restore downloaded state.
        this.#setSnapshot(this.#withPreferences({ ...cleanPrevious, status: "downloaded" }));
      }
    } catch (error: unknown) {
      this.#onError("Desktop update install failed.", error);
      this.#setSnapshot(
        this.#withPreferences({
          ...cleanPrevious,
          status: "downloaded",
          errorMessage: GENERIC_INSTALL_ERROR,
          installFailed: true,
        }),
      );
    } finally {
      this.#preparingInstall = false;
      if (!started) discard?.();
    }
  }

  /**
   * Silently applies a verified downloaded update during a normal user-initiated quit (without
   * relaunching). Returns true when the native installer took over quitting; returns false on any
   * error so `QuitGuard` always falls back cleanly to `app.quit()`.
   */
  async applyDownloadedUpdateOnQuit(): Promise<boolean> {
    const update = this.#downloaded();
    if (!update || !this.#adapter || this.#preparingInstall) return false;
    let discard: (() => void) | undefined;
    try {
      discard = await this.#prepareInstall?.(update, false);
      if (this.#downloaded()?.version !== update.version) {
        discard?.();
        return false;
      }
      await this.#adapter.quitAndInstall({ isSilent: true, isForceRunAfter: false });
      return true;
    } catch (error: unknown) {
      discard?.();
      this.#onError("Desktop silent update on quit failed.", error);
      return false;
    }
  }

  /** Validates and persists the `autoDownload` preference in `userData/update-preferences.json`. */
  setAutoDownload(raw: unknown): DesktopUpdateSnapshot {
    const parsed = z.boolean().safeParse(raw);
    if (!parsed.success) throw new Error("Invalid update setting.");
    this.#preferences = {
      autoDownload: parsed.data,
      ...(this.#preferences.dismissedVersion !== undefined && {
        dismissedVersion: this.#preferences.dismissedVersion,
      }),
    };
    writeUpdatePreferences(this.#prefsFile, this.#preferences);
    this.#setSnapshot(this.#withPreferences(this.#snapshot));
    return this.state();
  }

  /** Validates and persists the dismissed toast version in `userData/update-preferences.json`. */
  dismissVersion(raw: unknown): DesktopUpdateSnapshot {
    const parsed = semverSchema.safeParse(raw);
    if (!parsed.success) throw new Error("Invalid update version.");
    this.#preferences = {
      autoDownload: this.#preferences.autoDownload,
      dismissedVersion: parsed.data,
    };
    writeUpdatePreferences(this.#prefsFile, this.#preferences);
    this.#setSnapshot(this.#withPreferences(this.#snapshot));
    return this.state();
  }

  /** Opens the validated release notes link in the user's default browser. */
  async openReleaseNotes(): Promise<void> {
    const target = this.#snapshot.releaseNotesUrl;
    if (!target || !isAllowedReleaseLink(target)) return;
    await this.#openExternal(target);
  }

  /** Opens the validated manual download link in the user's default browser. */
  async openDownloadPage(): Promise<void> {
    const target = this.#snapshot.downloadUrl ?? this.#snapshot.releaseNotesUrl;
    if (!target || !isAllowedReleaseLink(target)) return;
    await this.#openExternal(target);
  }

  async #fetchAndValidateManifest(
    origin: URL,
  ): Promise<{ manifest: UpdateManifest; feedUrl: URL }> {
    const response = await this.#fetchManifest(
      resolveManifestUrl(origin),
      AbortSignal.timeout(MANIFEST_TIMEOUT_MS),
    );
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Manifest HTTP ${response.status}`);
    }
    const rawJson: unknown = JSON.parse(response.bodyText);
    const parsed = updateManifestSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new Error("Invalid update manifest schema.");
    }
    const feedUrl = resolveFeedUrl(origin, parsed.data.feedPath);
    if (!feedUrl) {
      throw new Error("Invalid update feedPath.");
    }
    return { manifest: parsed.data, feedUrl };
  }

  #evaluateManifest(
    manifest: UpdateManifest,
    feedUrl: URL,
    checkedAt: number,
  ): DesktopUpdateSnapshot {
    const base = this.#withPreferences({
      status: "up_to_date",
      currentVersion: this.#snapshot.currentVersion,
      required: false,
      canAutoUpdate: this.#runtimeCanAutoUpdate,
      lastCheckedAt: checkedAt,
    });

    // Emergency stop: paused manifest suppresses rollout immediately, including any downloaded build.
    if (manifest.paused) {
      this.#resolvedFeedUrl = undefined;
      this.#downloadedVersion = undefined;
      this.#setSnapshot(base);
      return this.state();
    }

    // Monotonic semver upgrade check: reject downgrades and already-current builds.
    const currentValid = parseSemver(this.#snapshot.currentVersion) !== undefined;
    if (!currentValid || compareSemver(manifest.version, this.#snapshot.currentVersion) <= 0) {
      this.#resolvedFeedUrl = undefined;
      this.#downloadedVersion = undefined;
      this.#setSnapshot(base);
      return this.state();
    }

    const required =
      manifest.minimumVersion !== undefined &&
      compareSemver(this.#snapshot.currentVersion, manifest.minimumVersion) < 0;
    const policy = this.#platformKey ? manifest.platforms[this.#platformKey] : undefined;
    const effectiveCanAutoUpdate = this.#runtimeCanAutoUpdate && policy?.mode === "auto";
    const downloadUrl = policy?.downloadUrl ?? manifest.releaseNotesUrl;

    this.#resolvedFeedUrl = feedUrl;

    // Preserve already-downloaded state when the same version is still latest.
    if (this.#downloadedVersion === manifest.version && effectiveCanAutoUpdate) {
      this.#setSnapshot({
        ...base,
        status: "downloaded",
        required,
        targetVersion: manifest.version,
        releaseNotesUrl: manifest.releaseNotesUrl,
        downloadUrl,
        canAutoUpdate: true,
      });
      return this.state();
    }

    this.#downloadedVersion = undefined;
    const availableSnapshot: DesktopUpdateSnapshot = {
      ...base,
      status: "available_manual",
      required,
      targetVersion: manifest.version,
      releaseNotesUrl: manifest.releaseNotesUrl,
      downloadUrl,
      canAutoUpdate: effectiveCanAutoUpdate,
    };

    if (effectiveCanAutoUpdate && this.#preferences.autoDownload && this.#adapter) {
      void this.#startDownload(availableSnapshot, feedUrl, { manual: false });
      return this.state();
    }

    this.#setSnapshot(availableSnapshot);
    return this.state();
  }

  #handleCheckFailure(previous: DesktopUpdateSnapshot, error: unknown): DesktopUpdateSnapshot {
    this.#onError("Desktop update check failed.", error);
    const cleanPrevious = stripTransientFields(previous);
    if (this.#inFlightManual) {
      // Preserve an already-verified downloaded update while surfacing the check error for retry.
      const nextStatus =
        previous.status === "downloaded" && this.#downloadedVersion !== undefined
          ? "downloaded"
          : "error";
      this.#setSnapshot(
        this.#withPreferences({
          ...cleanPrevious,
          status: nextStatus,
          errorMessage: GENERIC_CHECK_ERROR,
        }),
      );
    } else {
      // Background check failure stays silent and restores the previous stable snapshot.
      this.#setSnapshot(this.#withPreferences(cleanPrevious));
    }
    return this.state();
  }

  async #performCheck(
    origin: URL,
    previous: DesktopUpdateSnapshot,
  ): Promise<DesktopUpdateSnapshot> {
    try {
      const { manifest, feedUrl } = await this.#fetchAndValidateManifest(origin);
      const checkedAt = this.#now();
      this.#lastCompletedCheckAt = checkedAt;
      return this.#evaluateManifest(manifest, feedUrl, checkedAt);
    } catch (error: unknown) {
      return this.#handleCheckFailure(previous, error);
    }
  }

  #startDownload(
    availableFallback: DesktopUpdateSnapshot,
    feedUrl: URL,
    options: { manual: boolean },
  ): Promise<DesktopUpdateSnapshot> {
    const adapter = this.#adapter;
    const targetVersion = availableFallback.targetVersion;
    if (!adapter || !targetVersion) {
      this.#setSnapshot(availableFallback);
      return Promise.resolve(this.state());
    }

    this.#inFlightDownloadManual = options.manual;
    this.#setSnapshot({
      ...availableFallback,
      status: "downloading",
      progress: { percent: 0, transferredBytes: 0, totalBytes: 0 },
    });

    const onProgress = (nextProgress: NativeUpdaterProgress) => {
      if (this.#snapshot.status !== "downloading") return;
      const current = this.#snapshot.progress;
      if (
        current &&
        current.percent === nextProgress.percent &&
        current.transferredBytes === nextProgress.transferredBytes &&
        current.totalBytes === nextProgress.totalBytes
      ) {
        return;
      }
      this.#setSnapshot({
        ...this.#snapshot,
        progress: {
          percent: nextProgress.percent,
          transferredBytes: nextProgress.transferredBytes,
          totalBytes: nextProgress.totalBytes,
        },
      });
    };

    const run = adapter
      .download(feedUrl, { onProgress })
      .then(() => {
        this.#downloadedVersion = targetVersion;
        const { progress: _ignoredProgress, ...rest } = stripTransientFields(this.#snapshot);
        this.#setSnapshot(this.#withPreferences({ ...rest, status: "downloaded" }));
        return this.state();
      })
      .catch((error: unknown) => {
        this.#onError("Desktop update download failed.", error);
        if (this.#inFlightDownloadManual) {
          this.#setSnapshot(
            this.#withPreferences({
              ...availableFallback,
              status: "error",
              errorMessage: GENERIC_DOWNLOAD_ERROR,
            }),
          );
        } else {
          // Background auto-download failure stays silent and leaves the manual action available.
          this.#setSnapshot(this.#withPreferences(availableFallback));
        }
        return this.state();
      })
      .finally(() => {
        this.#inFlightDownload = undefined;
        this.#inFlightDownloadManual = false;
      });

    this.#inFlightDownload = run;
    return run;
  }

  #withPreferences(
    snapshot: Omit<DesktopUpdateSnapshot, "autoDownload" | "dismissedVersion">,
  ): DesktopUpdateSnapshot {
    return {
      ...snapshot,
      autoDownload: this.#preferences.autoDownload,
      ...(this.#preferences.dismissedVersion !== undefined && {
        dismissedVersion: this.#preferences.dismissedVersion,
      }),
    };
  }

  #setSnapshot(next: DesktopUpdateSnapshot): void {
    this.#snapshot = next;
    this.#onChange?.(this.state());
  }
}
