import { z } from "zod";

import {
  parseSemver,
  resolvePlatformKey,
  resolveUpdateOrigin,
  semverSchema,
  type UpdatePlatformKey,
} from "./update-manifest.ts";
import type { DesktopUpdateSnapshot } from "./update-ipc.ts";
import type { UpdatePreferences } from "./update-preferences.ts";

/** Delay before the first background startup update check (10-15s window per ADR-0051). */
export const DEFAULT_STARTUP_CHECK_DELAY_MS = 12_000;
/** Periodic background update polling interval (4 hours). */
export const PERIODIC_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
/** Minimum elapsed time since the last completed check before system resume triggers a catch-up check (1 hour). */
export const RESUME_CHECK_MIN_INTERVAL_MS = 60 * 60 * 1000;

export interface UpdateSchedulerOptions {
  readonly startupDelayMs?: number;
  readonly pollIntervalMs?: number;
}

export interface DownloadedDesktopUpdate {
  readonly version: string;
  readonly releaseNotesUrl?: string;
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

export function runtimeSupportsAutoUpdate(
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

export function cloneSnapshot(snapshot: DesktopUpdateSnapshot): DesktopUpdateSnapshot {
  return {
    ...snapshot,
    ...(snapshot.progress && { progress: { ...snapshot.progress } }),
  };
}

export function stripTransientFields(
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

/** Schedules one background startup check when updates are enabled; returns a cancel function. */
export function scheduleStartupCheck(
  status: DesktopUpdateSnapshot["status"],
  run: () => void,
  delayMs = DEFAULT_STARTUP_CHECK_DELAY_MS,
): () => void {
  if (status === "disabled") return () => undefined;
  const timer = setTimeout(run, delayMs);
  timer.unref();
  return () => clearTimeout(timer);
}

/** Starts background startup and periodic update checks; returns a cleanup function. */
export function startUpdateScheduler(
  status: DesktopUpdateSnapshot["status"],
  run: () => void,
  options?: UpdateSchedulerOptions,
): () => void {
  if (status === "disabled") return () => undefined;
  const stopStartup = scheduleStartupCheck(
    status,
    run,
    options?.startupDelayMs ?? DEFAULT_STARTUP_CHECK_DELAY_MS,
  );
  const poll = setInterval(run, options?.pollIntervalMs ?? PERIODIC_CHECK_INTERVAL_MS);
  poll.unref();
  return () => {
    stopStartup();
    clearInterval(poll);
  };
}

/** Returns true when a resume-triggered catch-up check may start. */
export function canCheckOnResume(input: {
  status: DesktopUpdateSnapshot["status"];
  checkInFlight: boolean;
  lastCompletedCheckAt: number | undefined;
  now: number;
}): boolean {
  if (
    input.status === "disabled" ||
    input.status === "checking" ||
    input.status === "downloading" ||
    input.status === "installing" ||
    input.checkInFlight
  ) {
    return false;
  }
  return (
    input.lastCompletedCheckAt === undefined ||
    input.now - input.lastCompletedCheckAt >= RESUME_CHECK_MIN_INTERVAL_MS
  );
}

/** Returns the installable downloaded update when the snapshot and adapter are ready. */
export function downloadedUpdate(
  snapshot: DesktopUpdateSnapshot,
  downloadedVersion: string | undefined,
  hasAdapter: boolean,
): DownloadedDesktopUpdate | undefined {
  if (
    snapshot.status !== "downloaded" ||
    downloadedVersion === undefined ||
    !hasAdapter
  ) {
    return undefined;
  }
  const { releaseNotesUrl } = snapshot;
  return {
    version: downloadedVersion,
    ...(releaseNotesUrl && { releaseNotesUrl }),
  };
}

/** Validates the `autoDownload` preference and returns updated preferences. */
export function setAutoDownloadPreference(
  preferences: UpdatePreferences,
  raw: unknown,
): UpdatePreferences {
  const parsed = z.boolean().safeParse(raw);
  if (!parsed.success) throw new Error("Invalid update setting.");
  return {
    autoDownload: parsed.data,
    ...(preferences.dismissedVersion !== undefined && {
      dismissedVersion: preferences.dismissedVersion,
    }),
  };
}

/** Validates the dismissed toast version and returns updated preferences. */
export function dismissVersionPreference(
  preferences: UpdatePreferences,
  raw: unknown,
): UpdatePreferences {
  const parsed = semverSchema.safeParse(raw);
  if (!parsed.success) throw new Error("Invalid update version.");
  return {
    autoDownload: preferences.autoDownload,
    dismissedVersion: parsed.data,
  };
}

/** Resolves update enablement, platform capability, and the effective current version. */
export function resolveUpdateSettings(options: {
  appVersion: string;
  isPackaged: boolean;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  arch: string;
}): {
  currentVersion: string;
  platformKey: UpdatePlatformKey | undefined;
  runtimeCanAutoUpdate: boolean;
  origin: URL | undefined;
  invalidOrigin: boolean;
} {
  const platformKey = resolvePlatformKey(options.platform, options.arch);
  const runtimeCanAutoUpdate = runtimeSupportsAutoUpdate(platformKey, options.env);
  const currentVersion = resolveAppVersion(options.appVersion, options.isPackaged, options.env);
  const disabledByEnv = options.env.SIGO_DISABLE_AUTO_UPDATE?.trim() === "1";
  const resolved = resolveUpdateOrigin(options.env.SIGO_UPDATES_URL);
  const enabled =
    !disabledByEnv && resolved !== undefined && (options.isPackaged || resolved.isOverride);
  return {
    currentVersion,
    platformKey,
    runtimeCanAutoUpdate,
    origin: enabled ? resolved.origin : undefined,
    invalidOrigin: resolved === undefined,
  };
}
