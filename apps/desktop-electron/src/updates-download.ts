import type { DesktopUpdateSnapshot } from "./update-ipc.ts";
import type { NativeUpdaterAdapter, NativeUpdaterProgress } from "./updater-adapter.ts";
import type { UpdateSnapshots } from "./updates-check.ts";
import { stripTransientFields } from "./updates-support.ts";

export interface DownloadHost {
  readonly adapter: NativeUpdaterAdapter | undefined;
  snapshot(): DesktopUpdateSnapshot;
  resolvedFeedUrl(): URL | undefined;
  setSnapshot(snapshot: DesktopUpdateSnapshot): void;
  withPreferences(snapshot: UpdateSnapshots): DesktopUpdateSnapshot;
  state(): DesktopUpdateSnapshot;
  onError(message: string, cause?: unknown): void;
  isManual(): boolean;
  setManual(): void;
  inFlight(): Promise<DesktopUpdateSnapshot> | undefined;
  setInFlight(run: Promise<DesktopUpdateSnapshot>): void;
  setDownloadedVersion(version: string): void;
}

/** Starts an explicit user-triggered download when the platform supports auto-update. */
export function downloadUpdate(host: DownloadHost): Promise<DesktopUpdateSnapshot> {
  const snapshot = host.snapshot();
  if (
    snapshot.status === "disabled" ||
    snapshot.status === "downloaded" ||
    snapshot.status === "installing"
  ) {
    return Promise.resolve(host.state());
  }
  const inFlight = host.inFlight();
  if (inFlight) {
    host.setManual();
    return inFlight;
  }
  const feedUrl = host.resolvedFeedUrl();
  if (!host.adapter || !feedUrl || !snapshot.canAutoUpdate || !snapshot.targetVersion) {
    return Promise.resolve(host.state());
  }
  const { progress: _ignoredProgress, ...rest } = stripTransientFields(snapshot);
  const fallback = host.withPreferences({ ...rest, status: "available_manual" });
  return startDownload(host, fallback, feedUrl, { manual: true });
}

/** Runs a native updater download, forwarding progress and mapping failures to the caller's snapshot. */
export function startDownload(
  host: DownloadHost,
  availableFallback: DesktopUpdateSnapshot,
  feedUrl: URL,
  options: { manual: boolean },
): Promise<DesktopUpdateSnapshot> {
  const adapter = host.adapter;
  const targetVersion = availableFallback.targetVersion;
  if (!adapter || !targetVersion) {
    host.setSnapshot(availableFallback);
    return Promise.resolve(host.state());
  }

  host.setSnapshot({
    ...availableFallback,
    status: "downloading",
    progress: { percent: 0, transferredBytes: 0, totalBytes: 0 },
  });

  const onProgress = (nextProgress: NativeUpdaterProgress) => {
    const snapshot = host.snapshot();
    if (snapshot.status !== "downloading") return;
    const current = snapshot.progress;
    if (
      current &&
      current.percent === nextProgress.percent &&
      current.transferredBytes === nextProgress.transferredBytes &&
      current.totalBytes === nextProgress.totalBytes
    ) {
      return;
    }
    host.setSnapshot({
      ...snapshot,
      progress: {
        percent: nextProgress.percent,
        transferredBytes: nextProgress.transferredBytes,
        totalBytes: nextProgress.totalBytes,
      },
    });
  };

  return adapter
    .download(feedUrl, { onProgress })
    .then(() => {
      host.setDownloadedVersion(targetVersion);
      const { progress: _ignoredProgress, ...rest } = stripTransientFields(host.snapshot());
      host.setSnapshot(host.withPreferences({ ...rest, status: "downloaded" }));
      return host.state();
    })
    .catch((error: unknown) => {
      host.onError("Desktop update download failed.", error);
      if (host.isManual() || options.manual) {
        host.setSnapshot(
          host.withPreferences({
            ...availableFallback,
            status: "error",
            errorMessage: "Could not download the update. Please try again.",
          }),
        );
      } else {
        // Background auto-download failure stays silent and leaves the manual action available.
        host.setSnapshot(host.withPreferences(availableFallback));
      }
      return host.state();
    });
}
