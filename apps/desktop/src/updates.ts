import { request as httpRequest } from "node:http";
import { join } from "node:path";

import type { MenuItemConstructorOptions } from "electron";
import { z } from "zod";

import {
  compareSemver,
  isAllowedReleaseLink,
  isLoopbackHostname,
  parseSemver,
  releaseUrlSchema,
  resolveFeedUrl,
  resolveManifestUrl,
  resolvePlatformKey,
  resolveUpdateOrigin,
  semverSchema,
  updateManifestSchema,
  type UpdatePlatformKey,
} from "./update-manifest.ts";
import {
  readUpdatePreferences,
  UPDATE_PREFERENCES_FILENAME,
  writeUpdatePreferences,
  type UpdatePreferences,
} from "./update-preferences.ts";
import type { NativeUpdaterAdapter, NativeUpdaterProgress } from "./updater-adapter.ts";

/** Stable application menu item ID for the dynamic update action right below "About Sigo". */
export const DESKTOP_UPDATE_MENU_ITEM_ID = "desktop-update-action";

/** IPC channel names for Desktop update queries, mutations, and change notifications. */
export const updateChannels = {
  state: "desktop-updates-state",
  check: "desktop-updates-check",
  download: "desktop-updates-download",
  install: "desktop-updates-install",
  setAutoDownload: "desktop-updates-set-auto-download",
  dismissVersion: "desktop-updates-dismiss-version",
  openReleaseNotes: "desktop-updates-open-release-notes",
  openDownloadPage: "desktop-updates-open-download-page",
  changed: "desktop-updates-changed",
} as const;

export const desktopUpdateStatusSchema = z.enum([
  "disabled",
  "idle",
  "checking",
  "up_to_date",
  "available_manual",
  "downloading",
  "downloaded",
  "installing",
  "error",
]);

export type DesktopUpdateStatus = z.infer<typeof desktopUpdateStatusSchema>;

export const desktopUpdateProgressSchema = z.strictObject({
  percent: z.number().min(0).max(100),
  transferredBytes: z.number().nonnegative(),
  totalBytes: z.number().nonnegative(),
});

export type DesktopUpdateProgress = z.infer<typeof desktopUpdateProgressSchema>;

export const desktopUpdateSnapshotSchema = z.strictObject({
  status: desktopUpdateStatusSchema,
  currentVersion: z.string().min(1),
  autoDownload: z.boolean(),
  required: z.boolean(),
  manualCheck: z.boolean().optional(),
  targetVersion: semverSchema.optional(),
  releaseNotesUrl: releaseUrlSchema.optional(),
  downloadUrl: releaseUrlSchema.optional(),
  canAutoUpdate: z.boolean(),
  progress: desktopUpdateProgressSchema.optional(),
  lastCheckedAt: z.number().int().nonnegative().optional(),
  dismissedVersion: semverSchema.optional(),
  errorMessage: z.string().min(1).optional(),
});

export type DesktopUpdateSnapshot = z.infer<typeof desktopUpdateSnapshotSchema>;

const MANIFEST_TIMEOUT_MS = 15_000;
const MAX_MANIFEST_BYTES = 64 * 1024;
/** Delay before the first background startup update check (10-15s window per ADR-0049). */
export const DEFAULT_STARTUP_CHECK_DELAY_MS = 12_000;
/** Periodic background update polling interval (4 hours). */
export const PERIODIC_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
/** Minimum elapsed time since the last completed check before system resume triggers a catch-up check (1 hour). */
export const RESUME_CHECK_MIN_INTERVAL_MS = 60 * 60 * 1000;
const GENERIC_CHECK_ERROR = "Could not check for updates. Please try again.";
const GENERIC_DOWNLOAD_ERROR = "Could not download the update. Please try again.";

export interface ManifestFetchResult {
  readonly status: number;
  readonly bodyText: string;
}

export type ManifestFetcher = (url: URL, signal: AbortSignal) => Promise<ManifestFetchResult>;

export interface UpdateMenuActions {
  check(): void;
  download(): void;
  install(): void;
  openDownloadPage(): void;
}

export interface UpdateSchedulerOptions {
  readonly startupDelayMs?: number;
  readonly pollIntervalMs?: number;
}

export interface DesktopUpdatesOptions {
  readonly userData: string;
  readonly appVersion: string;
  readonly isPackaged: boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  readonly adapter?: NativeUpdaterAdapter;
  readonly quitForUpdate?: (install: () => void | Promise<void>) => Promise<void>;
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
  // Windows remains manual until Authenticode code signing is configured (ADR-0049).
  return false;
}

/** Anonymous loopback HTTP GET that bypasses `HTTP_PROXY` / `NODE_USE_ENV_PROXY` via `agent: false`. */
function fetchLoopbackManifest(url: URL, signal: AbortSignal): Promise<ManifestFetchResult> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      url,
      {
        method: "GET",
        headers: { Accept: "application/json" },
        agent: false,
        signal,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.resume();
          reject(new Error("Unexpected redirect while fetching update manifest."));
          return;
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on("data", (chunk: Buffer) => {
          bytes += chunk.byteLength;
          if (bytes > MAX_MANIFEST_BYTES) {
            res.destroy(new Error("Update manifest exceeded maximum size."));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          resolve({ status, bodyText: Buffer.concat(chunks).toString("utf8") });
        });
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end();
  });
}

async function fetchDefaultManifest(url: URL, signal: AbortSignal): Promise<ManifestFetchResult> {
  if (url.protocol === "http:" && isLoopbackHostname(url.hostname)) {
    return fetchLoopbackManifest(url, signal);
  }
  if (url.protocol !== "https:") {
    throw new Error("Refusing non-HTTPS update manifest URL.");
  }
  const response = await fetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    credentials: "omit",
    redirect: "error",
    signal,
  });
  const reader = response.body?.getReader();
  if (!reader) {
    return { status: response.status, bodyText: "" };
  }
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    bytes += part.value.byteLength;
    if (bytes > MAX_MANIFEST_BYTES) {
      await reader.cancel();
      throw new Error("Update manifest exceeded maximum size.");
    }
    chunks.push(part.value);
  }
  return { status: response.status, bodyText: Buffer.concat(chunks).toString("utf8") };
}

/** Builds the dynamic `Sigo` application menu item displayed directly below "About Sigo". */
export function buildUpdateMenuItem(
  snapshot: DesktopUpdateSnapshot,
  actions: UpdateMenuActions,
): MenuItemConstructorOptions {
  switch (snapshot.status) {
    case "disabled":
      return {
        id: DESKTOP_UPDATE_MENU_ITEM_ID,
        label: "Check for Updates...",
        enabled: false,
      };
    case "checking":
      return {
        id: DESKTOP_UPDATE_MENU_ITEM_ID,
        label: "Checking for Updates...",
        enabled: false,
      };
    case "available_manual":
      return {
        id: DESKTOP_UPDATE_MENU_ITEM_ID,
        label: snapshot.targetVersion
          ? `Download Update (v${snapshot.targetVersion})...`
          : "Download Update...",
        enabled: true,
        click: () => (snapshot.canAutoUpdate ? actions.download() : actions.openDownloadPage()),
      };
    case "downloading": {
      const percent = Math.round(snapshot.progress?.percent ?? 0);
      return {
        id: DESKTOP_UPDATE_MENU_ITEM_ID,
        label: `Downloading Update (${percent}%)...`,
        enabled: false,
      };
    }
    case "downloaded":
      return {
        id: DESKTOP_UPDATE_MENU_ITEM_ID,
        label: snapshot.targetVersion
          ? `Restart to Update (v${snapshot.targetVersion})...`
          : "Restart to Update...",
        enabled: true,
        click: () => actions.install(),
      };
    case "installing":
      return {
        id: DESKTOP_UPDATE_MENU_ITEM_ID,
        label: "Installing Update...",
        enabled: false,
      };
    case "idle":
    case "up_to_date":
    case "error":
      return {
        id: DESKTOP_UPDATE_MENU_ITEM_ID,
        label: "Check for Updates...",
        enabled: true,
        click: () => actions.check(),
      };
  }
}

function cloneSnapshot(snapshot: DesktopUpdateSnapshot): DesktopUpdateSnapshot {
  return {
    ...snapshot,
    ...(snapshot.progress && { progress: { ...snapshot.progress } }),
  };
}

/**
 * Main-process Desktop update controller (ADR-0049): owns manifest checking, platform capability
 * evaluation, concurrent check deduplication, error redaction, and `userData/update-preferences.json`.
 */
export class DesktopUpdates {
  readonly #prefsFile: string;
  readonly #origin: URL | undefined;
  readonly #platformKey: UpdatePlatformKey | undefined;
  readonly #runtimeCanAutoUpdate: boolean;
  readonly #adapter: NativeUpdaterAdapter | undefined;
  readonly #quitForUpdate: ((install: () => void | Promise<void>) => Promise<void>) | undefined;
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
    this.#snapshot = {
      status: enabled ? "idle" : "disabled",
      currentVersion,
      autoDownload: this.#preferences.autoDownload,
      required: false,
      canAutoUpdate: enabled ? this.#runtimeCanAutoUpdate : false,
      ...(this.#preferences.dismissedVersion !== undefined && {
        dismissedVersion: this.#preferences.dismissedVersion,
      }),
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
    const { errorMessage: _ignoredError, ...withoutError } = previous;
    this.#setSnapshot({
      ...withoutError,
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
    const {
      errorMessage: _ignoredError,
      progress: _ignoredProgress,
      manualCheck: _ignoredManual,
      ...rest
    } = this.#snapshot;
    const fallback: DesktopUpdateSnapshot = {
      ...rest,
      status: "available_manual",
      autoDownload: this.#preferences.autoDownload,
      ...(this.#preferences.dismissedVersion !== undefined && {
        dismissedVersion: this.#preferences.dismissedVersion,
      }),
    };
    return this.#startDownload(fallback, this.#resolvedFeedUrl, { manual: true });
  }

  /** Transitions to `installing` and coordinates controlled update restart via `QuitGuard`. */
  async install(): Promise<void> {
    if (!this.hasDownloadedUpdate() || !this.#quitForUpdate || !this.#adapter) return;
    const previous = cloneSnapshot(this.#snapshot);
    const adapter = this.#adapter;
    this.#setSnapshot({
      ...previous,
      status: "installing",
    });
    try {
      await this.#quitForUpdate(() => {
        adapter.quitAndInstall({ isSilent: false, isForceRunAfter: true });
      });
    } catch (error: unknown) {
      this.#onError("Desktop update install failed.", error);
      this.#setSnapshot(previous);
    }
  }

  /**
   * Silently applies a verified downloaded update during a normal user-initiated quit (without
   * relaunching). Returns true when the native installer took over quitting.
   */
  applyDownloadedUpdateOnQuit(): boolean {
    if (!this.hasDownloadedUpdate() || !this.#adapter) return false;
    try {
      this.#adapter.quitAndInstall({ isSilent: true, isForceRunAfter: false });
      return true;
    } catch (error: unknown) {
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
    this.#setSnapshot({
      ...this.#snapshot,
      autoDownload: this.#preferences.autoDownload,
    });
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
    this.#setSnapshot({
      ...this.#snapshot,
      dismissedVersion: parsed.data,
    });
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

  async #performCheck(
    origin: URL,
    previous: DesktopUpdateSnapshot,
  ): Promise<DesktopUpdateSnapshot> {
    const manifestUrl = resolveManifestUrl(origin);
    try {
      const response = await this.#fetchManifest(
        manifestUrl,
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
      const manifest = parsed.data;
      const feedUrl = resolveFeedUrl(origin, manifest.feedPath);
      if (!feedUrl) {
        throw new Error("Invalid update feedPath.");
      }

      const checkedAt = this.#now();
      this.#lastCompletedCheckAt = checkedAt;
      const base: DesktopUpdateSnapshot = {
        status: "up_to_date",
        currentVersion: this.#snapshot.currentVersion,
        autoDownload: this.#preferences.autoDownload,
        required: false,
        canAutoUpdate: this.#runtimeCanAutoUpdate,
        lastCheckedAt: checkedAt,
        ...(this.#preferences.dismissedVersion !== undefined && {
          dismissedVersion: this.#preferences.dismissedVersion,
        }),
      };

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
    } catch (error: unknown) {
      this.#onError("Desktop update check failed.", error);
      if (this.#inFlightManual) {
        const { manualCheck: _ignoredManual, ...rest } = previous;
        this.#setSnapshot({
          ...rest,
          status: "error",
          autoDownload: this.#preferences.autoDownload,
          ...(this.#preferences.dismissedVersion !== undefined && {
            dismissedVersion: this.#preferences.dismissedVersion,
          }),
          errorMessage: GENERIC_CHECK_ERROR,
        });
      } else {
        // Background check failure stays silent and restores the previous stable snapshot.
        this.#setSnapshot({
          ...previous,
          autoDownload: this.#preferences.autoDownload,
          ...(this.#preferences.dismissedVersion !== undefined && {
            dismissedVersion: this.#preferences.dismissedVersion,
          }),
        });
      }
      return this.state();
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
        const { progress: _ignoredProgress, errorMessage: _ignoredError, ...rest } = this.#snapshot;
        this.#setSnapshot({
          ...rest,
          status: "downloaded",
          autoDownload: this.#preferences.autoDownload,
          ...(this.#preferences.dismissedVersion !== undefined && {
            dismissedVersion: this.#preferences.dismissedVersion,
          }),
        });
        return this.state();
      })
      .catch((error: unknown) => {
        this.#onError("Desktop update download failed.", error);
        if (this.#inFlightDownloadManual) {
          this.#setSnapshot({
            ...availableFallback,
            status: "error",
            autoDownload: this.#preferences.autoDownload,
            ...(this.#preferences.dismissedVersion !== undefined && {
              dismissedVersion: this.#preferences.dismissedVersion,
            }),
            errorMessage: GENERIC_DOWNLOAD_ERROR,
          });
        } else {
          // Background auto-download failure stays silent and leaves the manual action available.
          this.#setSnapshot({
            ...availableFallback,
            autoDownload: this.#preferences.autoDownload,
            ...(this.#preferences.dismissedVersion !== undefined && {
              dismissedVersion: this.#preferences.dismissedVersion,
            }),
          });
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

  #setSnapshot(next: DesktopUpdateSnapshot): void {
    this.#snapshot = next;
    this.#onChange?.(this.state());
  }
}
