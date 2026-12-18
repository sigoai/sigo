import type { ManifestFetcher } from "./update-fetch.ts";
import type { DesktopUpdateSnapshot } from "./update-ipc.ts";
import {
  compareSemver,
  parseSemver,
  resolveFeedUrl,
  resolveManifestUrl,
  updateManifestSchema,
  type UpdateManifest,
  type UpdatePlatformKey,
} from "./update-manifest.ts";
import type { UpdatePreferences } from "./update-preferences.ts";
import { stripTransientFields } from "./updates-support.ts";

export const MANIFEST_TIMEOUT_MS = 15_000;
export const GENERIC_CHECK_ERROR = "Could not check for updates. Please try again.";

export type UpdateSnapshots = Omit<DesktopUpdateSnapshot, "autoDownload" | "dismissedVersion">;

export async function fetchAndValidateManifest(
  fetchManifest: ManifestFetcher,
  origin: URL,
): Promise<{ manifest: UpdateManifest; feedUrl: URL }> {
  const response = await fetchManifest(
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

export interface ManifestEvaluationInput {
  readonly manifest: UpdateManifest;
  readonly feedUrl: URL;
  readonly checkedAt: number;
  readonly current: DesktopUpdateSnapshot;
  readonly preferences: UpdatePreferences;
  readonly platformKey: UpdatePlatformKey | undefined;
  readonly runtimeCanAutoUpdate: boolean;
  readonly downloadedVersion: string | undefined;
  readonly hasAdapter: boolean;
}

export interface ManifestEvaluation {
  readonly resolvedFeedUrl: URL | undefined;
  readonly downloadedVersion: string | undefined;
  readonly snapshot: UpdateSnapshots;
  readonly autoDownload: { readonly snapshot: UpdateSnapshots; readonly feedUrl: URL } | undefined;
}

export function evaluateManifest(input: ManifestEvaluationInput): ManifestEvaluation {
  const { manifest, feedUrl, checkedAt, current } = input;
  const base: UpdateSnapshots = {
    status: "up_to_date",
    currentVersion: current.currentVersion,
    required: false,
    canAutoUpdate: input.runtimeCanAutoUpdate,
    lastCheckedAt: checkedAt,
  };

  // Emergency stop: paused manifest suppresses rollout immediately, including any downloaded build.
  if (manifest.paused) {
    return {
      resolvedFeedUrl: undefined,
      downloadedVersion: undefined,
      snapshot: base,
      autoDownload: undefined,
    };
  }

  // Monotonic semver upgrade check: reject downgrades and already-current builds.
  const currentValid = parseSemver(current.currentVersion) !== undefined;
  if (!currentValid || compareSemver(manifest.version, current.currentVersion) <= 0) {
    return {
      resolvedFeedUrl: undefined,
      downloadedVersion: undefined,
      snapshot: base,
      autoDownload: undefined,
    };
  }

  const required =
    manifest.minimumVersion !== undefined &&
    compareSemver(current.currentVersion, manifest.minimumVersion) < 0;
  const policy = input.platformKey ? manifest.platforms[input.platformKey] : undefined;
  const effectiveCanAutoUpdate = input.runtimeCanAutoUpdate && policy?.mode === "auto";
  const downloadUrl = policy?.downloadUrl ?? manifest.releaseNotesUrl;

  // Preserve already-downloaded state when the same version is still latest.
  if (input.downloadedVersion === manifest.version && effectiveCanAutoUpdate) {
    return {
      resolvedFeedUrl: feedUrl,
      downloadedVersion: manifest.version,
      snapshot: {
        ...base,
        status: "downloaded",
        required,
        targetVersion: manifest.version,
        releaseNotesUrl: manifest.releaseNotesUrl,
        downloadUrl,
        canAutoUpdate: true,
      },
      autoDownload: undefined,
    };
  }

  const availableSnapshot: UpdateSnapshots = {
    ...base,
    status: "available_manual",
    required,
    targetVersion: manifest.version,
    releaseNotesUrl: manifest.releaseNotesUrl,
    downloadUrl,
    canAutoUpdate: effectiveCanAutoUpdate,
  };

  if (effectiveCanAutoUpdate && input.preferences.autoDownload && input.hasAdapter) {
    return {
      resolvedFeedUrl: feedUrl,
      downloadedVersion: undefined,
      snapshot: availableSnapshot,
      autoDownload: { snapshot: availableSnapshot, feedUrl },
    };
  }

  return {
    resolvedFeedUrl: feedUrl,
    downloadedVersion: undefined,
    snapshot: availableSnapshot,
    autoDownload: undefined,
  };
}

/** Restores the previous stable snapshot after a failed check, surfacing a redacted error for manual checks. */
export function failedCheckSnapshot(
  previous: DesktopUpdateSnapshot,
  manual: boolean,
  downloadedVersion: string | undefined,
): UpdateSnapshots {
  const cleanPrevious = stripTransientFields(previous);
  if (!manual) return cleanPrevious;
  const status =
    previous.status === "downloaded" && downloadedVersion !== undefined ? "downloaded" : "error";
  return { ...cleanPrevious, status, errorMessage: GENERIC_CHECK_ERROR };
}
