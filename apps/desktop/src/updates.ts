import { join } from "node:path";

import type { MenuItemConstructorOptions } from "electron";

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
  isAllowedReleaseLink,
  type UpdateManifest,
  type UpdatePlatformKey,
} from "./update-manifest.ts";
import {
  readUpdatePreferences,
  UPDATE_PREFERENCES_FILENAME,
  writeUpdatePreferences,
  type UpdatePreferences,
} from "./update-preferences.ts";
import {
  evaluateManifest,
  failedCheckSnapshot,
  fetchAndValidateManifest,
} from "./updates-check.ts";
import { downloadUpdate, startDownload, type DownloadHost } from "./updates-download.ts";
import {
  applyDownloadedUpdateOnQuit,
  installDownloadedUpdate,
  type InstallHost,
} from "./updates-install.ts";
import {
  canCheckOnResume,
  cloneSnapshot,
  dismissVersionPreference,
  downloadedUpdate,
  resolveAppVersion,
  resolveStartupCheckDelayMs,
  resolveUpdateSettings,
  scheduleStartupCheck,
  setAutoDownloadPreference,
  startUpdateScheduler,
  stripTransientFields,
  DEFAULT_STARTUP_CHECK_DELAY_MS,
  PERIODIC_CHECK_INTERVAL_MS,
  RESUME_CHECK_MIN_INTERVAL_MS,
  type DownloadedDesktopUpdate,
  type UpdateSchedulerOptions,
} from "./updates-support.ts";
import type { NativeUpdaterAdapter } from "./updater-adapter.ts";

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
export {
  DEFAULT_STARTUP_CHECK_DELAY_MS,
  PERIODIC_CHECK_INTERVAL_MS,
  RESUME_CHECK_MIN_INTERVAL_MS,
  resolveAppVersion,
  resolveStartupCheckDelayMs,
  type DownloadedDesktopUpdate,
  type UpdateSchedulerOptions,
};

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
  readonly #installHost: InstallHost;
  readonly #downloadHost: DownloadHost;

  constructor(options: DesktopUpdatesOptions) {
    const settings = resolveUpdateSettings({
      appVersion: options.appVersion,
      isPackaged: options.isPackaged,
      env: options.env ?? process.env,
      platform: options.platform ?? process.platform,
      arch: options.arch ?? process.arch,
    });
    if (settings.invalidOrigin) {
      (options.onError ?? ((message, cause) => console.error(message, cause)))(
        "Desktop auto-update disabled: invalid SIGO_UPDATES_URL.",
      );
    }

    this.#prefsFile = join(options.userData, UPDATE_PREFERENCES_FILENAME);
    this.#preferences = readUpdatePreferences(this.#prefsFile);
    this.#platformKey = settings.platformKey;
    this.#runtimeCanAutoUpdate = settings.runtimeCanAutoUpdate;
    this.#adapter = options.adapter;
    this.#quitForUpdate = options.quitForUpdate;
    this.#prepareInstall = options.prepareInstall;
    this.#openExternal = options.openExternal;
    this.#onChange = options.onChange;
    this.#onError = options.onError ?? ((message, cause) => console.error(message, cause));
    this.#fetchManifest = options.fetchManifest ?? fetchDefaultManifest;
    this.#now = options.now ?? (() => Date.now());
    this.#origin = settings.origin;
    this.#snapshot = this.#withPreferences({
      status: settings.origin ? "idle" : "disabled",
      currentVersion: settings.currentVersion,
      required: false,
      canAutoUpdate: settings.origin ? settings.runtimeCanAutoUpdate : false,
    });
    this.#installHost = {
      adapter: this.#adapter,
      downloaded: () => this.#downloaded(),
      snapshot: () => this.#snapshot,
      setSnapshot: (snapshot) => this.#setSnapshot(snapshot),
      withPreferences: (snapshot) => this.#withPreferences(snapshot),
      onError: (message, cause) => this.#onError(message, cause),
      preparingInstall: () => this.#preparingInstall,
      setPreparingInstall: (value) => {
        this.#preparingInstall = value;
      },
      quitForUpdate: this.#quitForUpdate,
      prepareInstall: this.#prepareInstall,
    };
    this.#downloadHost = {
      adapter: this.#adapter,
      snapshot: () => this.#snapshot,
      setSnapshot: (snapshot) => this.#setSnapshot(snapshot),
      withPreferences: (snapshot) => this.#withPreferences(snapshot),
      resolvedFeedUrl: () => this.#resolvedFeedUrl,
      state: () => this.state(),
      onError: (message, cause) => this.#onError(message, cause),
      isManual: () => this.#inFlightDownloadManual,
      setManual: () => {
        this.#inFlightDownloadManual = true;
      },
      inFlight: () => this.#inFlightDownload,
      setInFlight: (run) => {
        this.#inFlightDownload = run;
      },
      setDownloadedVersion: (version) => {
        this.#downloadedVersion = version;
      },
    };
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
    return scheduleStartupCheck(this.#snapshot.status, () => void this.check({ manual: false }), delayMs);
  }

  /**
   * Starts background startup + periodic 4-hour update checks when updates are enabled.
   * Returns a cleanup function that cancels all timers.
   */
  startScheduler(options?: UpdateSchedulerOptions): () => void {
    return startUpdateScheduler(
      this.#snapshot.status,
      () => void this.check({ manual: false }),
      options,
    );
  }

  /**
   * Triggers a background catch-up check after system wake/resume if at least 1 hour has elapsed
   * since the last completed check. Returns true when a check was started.
   */
  handleSystemResume(): boolean {
    if (
      !canCheckOnResume({
        status: this.#snapshot.status,
        checkInFlight: this.#inFlightCheck !== undefined,
        lastCompletedCheckAt: this.#lastCompletedCheckAt,
        now: this.#now(),
      })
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
    return downloadUpdate(this.#downloadHost);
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
    return downloadedUpdate(
      this.#snapshot,
      this.#downloadedVersion,
      this.#adapter !== undefined,
    );
  }

  async #install(isSilent: boolean, relaunch: boolean, eligible: () => boolean): Promise<void> {
    await installDownloadedUpdate(this.#installHost, isSilent, relaunch, eligible);
  }

  /**
   * Silently applies a verified downloaded update during a normal user-initiated quit (without
   * relaunching). Returns true when the native installer took over quitting; returns false on any
   * error so `QuitGuard` always falls back cleanly to `app.quit()`.
   */
  applyDownloadedUpdateOnQuit(): Promise<boolean> {
    return applyDownloadedUpdateOnQuit(this.#installHost);
  }

  /** Validates and persists the `autoDownload` preference in `userData/update-preferences.json`. */
  setAutoDownload(raw: unknown): DesktopUpdateSnapshot {
    this.#preferences = setAutoDownloadPreference(this.#preferences, raw);
    writeUpdatePreferences(this.#prefsFile, this.#preferences);
    this.#setSnapshot(this.#withPreferences(this.#snapshot));
    return this.state();
  }

  /** Validates and persists the dismissed toast version in `userData/update-preferences.json`. */
  dismissVersion(raw: unknown): DesktopUpdateSnapshot {
    this.#preferences = dismissVersionPreference(this.#preferences, raw);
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

  #evaluateManifest(
    manifest: UpdateManifest,
    feedUrl: URL,
    checkedAt: number,
  ): DesktopUpdateSnapshot {
    const evaluation = evaluateManifest({
      manifest,
      feedUrl,
      checkedAt,
      current: this.#snapshot,
      preferences: this.#preferences,
      platformKey: this.#platformKey,
      runtimeCanAutoUpdate: this.#runtimeCanAutoUpdate,
      downloadedVersion: this.#downloadedVersion,
      hasAdapter: this.#adapter !== undefined,
    });
    this.#resolvedFeedUrl = evaluation.resolvedFeedUrl;
    this.#downloadedVersion = evaluation.downloadedVersion;
    if (evaluation.autoDownload) {
      void this.#startDownload(this.#withPreferences(evaluation.autoDownload.snapshot), feedUrl, {
        manual: false,
      });
      return this.state();
    }
    this.#setSnapshot(this.#withPreferences(evaluation.snapshot));
    return this.state();
  }

  #handleCheckFailure(previous: DesktopUpdateSnapshot, error: unknown): DesktopUpdateSnapshot {
    this.#onError("Desktop update check failed.", error);
    this.#setSnapshot(
      this.#withPreferences(
        failedCheckSnapshot(previous, this.#inFlightManual, this.#downloadedVersion),
      ),
    );
    return this.state();
  }

  async #performCheck(
    origin: URL,
    previous: DesktopUpdateSnapshot,
  ): Promise<DesktopUpdateSnapshot> {
    try {
      const { manifest, feedUrl } = await fetchAndValidateManifest(this.#fetchManifest, origin);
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
    this.#inFlightDownloadManual = options.manual;
    const run = startDownload(this.#downloadHost, availableFallback, feedUrl, options).finally(
      () => {
        this.#inFlightDownload = undefined;
        this.#inFlightDownloadManual = false;
      },
    );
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
