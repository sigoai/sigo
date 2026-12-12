import { AlertTriangle } from "lucide-react";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { z } from "zod";

import { Button } from "../../ui/index.ts";
import { toast } from "../../ui/sonner.tsx";
import { resolvePrimaryDesktopUpdateAction } from "./desktop-update-action.ts";
import type { DesktopUpdateSnapshot } from "./desktop-workbench.ts";
import { useDesktopBridge } from "./use-desktop-bridge.ts";
import {
  useDesktopUpdates,
  useDismissDesktopUpdateVersion,
  useDownloadDesktopUpdate,
  useInstallDesktopUpdate,
  useOpenDesktopDownloadPage,
  useOpenDesktopReleaseNotes,
} from "./use-desktop-updates.ts";

/** Stable Sonner toast id so optional Desktop update prompts never duplicate. */
export const DESKTOP_UPDATE_TOAST_ID = "desktop-update-available";

const completedUpdateSchema = z.object({
  version: z
    .string()
    .max(256)
    .regex(/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/),
  hasReleaseNotes: z.boolean(),
});

declare global {
  interface Window {
    sigoDesktopUpdateResumed?: Promise<void>;
  }
}

/** Report the installed release after the restored Workbench is visible. */
export function DesktopUpdateCompletion() {
  const updates = useDesktopBridge()?.updates;
  useEffect(() => {
    if (!updates?.takeCompletion) return;
    void Promise.resolve(window.sigoDesktopUpdateResumed)
      .then(() => updates.takeCompletion?.())
      .then((raw) => {
        const completed = completedUpdateSchema.safeParse(raw);
        if (!completed.success) return;
        const { version, hasReleaseNotes } = completed.data;
        toast.success(`Updated to ${version}`, {
          id: "desktop-update-completed",
          ...(hasReleaseNotes &&
            updates.openInstalledReleaseNotes && {
              action: {
                label: "Release notes",
                onClick: () => void updates.openInstalledReleaseNotes?.().catch(() => undefined),
              },
            }),
        });
      })
      .catch(() => undefined);
  }, [updates]);
  return null;
}

interface ActiveUpdateToast {
  readonly key: string;
  readonly id: string;
  suppressed: boolean;
}

export type OptionalUpdateToastSnapshot = DesktopUpdateSnapshot & {
  status: "downloaded" | "available_manual";
  targetVersion: string;
};

export type RequiredUpdateBannerSnapshot = DesktopUpdateSnapshot & {
  required: true;
  targetVersion: string;
};

/** Returns true when an optional update is ready to show a one-time Sonner toast. */
export function shouldShowUpdateToast(
  snapshot: DesktopUpdateSnapshot | undefined,
): snapshot is OptionalUpdateToastSnapshot {
  if (!snapshot || snapshot.required || !snapshot.targetVersion) return false;
  if (snapshot.status !== "downloaded" && snapshot.status !== "available_manual") return false;
  return (
    (snapshot.status === "downloaded" && snapshot.installFailed) ||
    snapshot.dismissedVersion !== snapshot.targetVersion
  );
}

/** Returns true when `minimumVersion` requires displaying the non-dismissible top banner. */
export function isRequiredDesktopUpdate(
  snapshot: DesktopUpdateSnapshot | undefined,
): snapshot is RequiredUpdateBannerSnapshot {
  if (!snapshot || !snapshot.required || !snapshot.targetVersion) return false;
  return (
    snapshot.status !== "disabled" && snapshot.status !== "idle" && snapshot.status !== "up_to_date"
  );
}

/** Subscribes to Desktop update state and returns whether the required upgrade banner should render. */
export function useRequiredDesktopUpdate(): boolean {
  const updates = useDesktopUpdates();
  return isRequiredDesktopUpdate(updates.data);
}

/**
 * Root-mounted Desktop update toast synchronizer (ADR-0051): displays one persistent Sonner toast
 * per target version when an optional update is downloaded or available for manual download.
 * Dismissing via "Later" or the close button persists `dismissedVersion` in userData so the same
 * version is never shown again until a newer release arrives.
 */
export function DesktopUpdateToastHost() {
  const updates = useDesktopUpdates();
  const { mutate: downloadUpdate } = useDownloadDesktopUpdate();
  const { mutate: installUpdate } = useInstallDesktopUpdate();
  const { mutate: openDownloadPage } = useOpenDesktopDownloadPage();
  const { mutate: dismissUpdateVersion } = useDismissDesktopUpdateVersion();
  const activeToastRef = useRef<ActiveUpdateToast | null>(null);
  const failureSequence = useRef(0);

  const snapshot = updates.data;
  const visible = shouldShowUpdateToast(snapshot);
  const status = visible ? snapshot.status : undefined;
  const targetVersion = visible ? snapshot.targetVersion : undefined;
  const canAutoUpdate = visible ? snapshot.canAutoUpdate : false;
  const downloadUrl = visible ? snapshot.downloadUrl : undefined;
  const installError = snapshot?.installFailed ? snapshot.errorMessage : undefined;

  useEffect(() => {
    if (!status || !targetVersion) {
      const active = activeToastRef.current;
      if (active) {
        active.suppressed = true;
        activeToastRef.current = null;
        toast.dismiss(active.id);
      }
      return;
    }

    const primaryAction = resolvePrimaryDesktopUpdateAction({
      status,
      canAutoUpdate,
      ...(downloadUrl !== undefined && { downloadUrl }),
    });
    if (!primaryAction) return;

    const key = `${status}:${targetVersion}:${primaryAction.kind}:${installError ?? ""}`;
    if (activeToastRef.current?.key === key) return;

    // A quick installer failure can arrive while Sonner is still dismissing the previous toast.
    const id = installError
      ? `${DESKTOP_UPDATE_TOAST_ID}-failure-${++failureSequence.current}`
      : DESKTOP_UPDATE_TOAST_ID;
    const active = activeToastRef.current;
    if (active) {
      active.suppressed = true;
      if (active.id !== id) toast.dismiss(active.id);
    }
    const handle: ActiveUpdateToast = { key, id, suppressed: false };
    activeToastRef.current = handle;

    const isDownloaded = primaryAction.kind === "install";
    const title = isDownloaded
      ? `Sigo v${targetVersion} is ready`
      : `Sigo v${targetVersion} is available`;
    const description = isDownloaded
      ? (installError ??
        "Restart Sigo to switch to the new version. Running terminals stay untouched.")
      : canAutoUpdate
        ? "Download the update in Sigo when you are ready."
        : "Download the latest installer from GitHub Releases.";

    const showToast = installError ? toast.error : toast;
    showToast(title, {
      id,
      duration: Number.POSITIVE_INFINITY,
      description,
      action: {
        label: primaryAction.label,
        onClick: () => {
          handle.suppressed = true;
          if (activeToastRef.current === handle) activeToastRef.current = null;
          if (primaryAction.kind === "install") {
            installUpdate();
          } else if (primaryAction.kind === "download") {
            downloadUpdate();
          } else if (primaryAction.kind === "open_download_page") {
            openDownloadPage();
          }
        },
      },
      cancel: {
        label: "Later",
        onClick: () => {
          handle.suppressed = true;
          if (activeToastRef.current === handle) activeToastRef.current = null;
          dismissUpdateVersion(targetVersion);
        },
      },
      onDismiss: () => {
        if (handle.suppressed) return;
        handle.suppressed = true;
        if (activeToastRef.current === handle) activeToastRef.current = null;
        dismissUpdateVersion(targetVersion);
      },
    });
  }, [
    status,
    targetVersion,
    canAutoUpdate,
    downloadUrl,
    installError,
    downloadUpdate,
    installUpdate,
    openDownloadPage,
    dismissUpdateVersion,
  ]);

  useEffect(
    () => () => {
      const active = activeToastRef.current;
      if (active) {
        active.suppressed = true;
        activeToastRef.current = null;
        toast.dismiss(active.id);
      }
    },
    [],
  );

  return null;
}

/** Keep the workbench mounted while concealing its contents and body-level portals during restart. */
export function DesktopUpdateRestartNotice() {
  const { data: snapshot } = useDesktopUpdates();
  if (snapshot?.status !== "installing") return null;
  return createPortal(
    <div
      role="status"
      data-slot="desktop-update-restarting"
      className="grid min-h-dvh place-items-center bg-surface-ground text-body-lg text-fg"
    >
      Restarting to update Sigo…
    </div>,
    document.body,
  );
}

function requiredBannerDetail(snapshot: RequiredUpdateBannerSnapshot): string {
  switch (snapshot.status) {
    case "downloaded":
      return (
        (snapshot.installFailed ? snapshot.errorMessage : undefined) ??
        `Version ${snapshot.currentVersion} is no longer supported. Restart Sigo to update; running terminals stay untouched.`
      );
    case "downloading": {
      const percent = Math.round(snapshot.progress?.percent ?? 0);
      return `Downloading Sigo v${snapshot.targetVersion} (${percent}%). Running terminals stay untouched.`;
    }
    case "installing":
      return `Restarting Sigo to apply v${snapshot.targetVersion}. Running terminals stay untouched.`;
    default:
      return snapshot.canAutoUpdate
        ? `Version ${snapshot.currentVersion} is no longer supported. Download and restart to continue; running terminals stay untouched.`
        : `Version ${snapshot.currentVersion} is no longer supported. Download the latest installer to continue; running terminals stay untouched.`;
  }
}

/**
 * Non-dismissible top-level workbench banner rendered when `manifest.minimumVersion` is strictly
 * greater than the running Desktop version (ADR-0051). Stays visible across Computer and Bot views
 * without terminating or interrupting running terminals.
 */
export function DesktopRequiredUpdateBanner() {
  const updates = useDesktopUpdates();
  const download = useDownloadDesktopUpdate();
  const install = useInstallDesktopUpdate();
  const openDownloadPage = useOpenDesktopDownloadPage();
  const openReleaseNotes = useOpenDesktopReleaseNotes();

  const snapshot = updates.data;
  if (!isRequiredDesktopUpdate(snapshot)) return null;
  const primaryAction = resolvePrimaryDesktopUpdateAction(snapshot);

  return (
    <section
      aria-label="Update required"
      data-slot="desktop-update-required-banner"
      className="flex flex-wrap items-center gap-3 border-b border-line-hair bg-status-attention-dim px-4.5 py-2.5 text-body"
    >
      <AlertTriangle aria-hidden="true" className="size-4 flex-none text-status-attention" />
      <div role="alert" className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="font-semibold text-fg">
          Update to Sigo v{snapshot.targetVersion} required
        </span>
        <span className="text-body-sm text-fg-muted">{requiredBannerDetail(snapshot)}</span>
      </div>
      <div className="flex flex-none items-center gap-2">
        {snapshot.releaseNotesUrl && (
          <Button
            type="button"
            variant="ghost"
            size="small"
            disabled={openReleaseNotes.isPending}
            onClick={() => openReleaseNotes.mutate()}
          >
            Release notes
          </Button>
        )}
        {primaryAction?.kind === "install" && (
          <Button
            type="button"
            variant="primary"
            size="small"
            loading={install.isPending}
            onClick={() => install.mutate()}
          >
            {primaryAction.label}
          </Button>
        )}
        {(primaryAction?.kind === "installing" || primaryAction?.kind === "downloading") && (
          <Button type="button" variant="primary" size="small" loading disabled>
            {primaryAction.label}
          </Button>
        )}
        {primaryAction?.kind === "download" && (
          <Button
            type="button"
            variant="primary"
            size="small"
            loading={download.isPending}
            onClick={() => download.mutate()}
          >
            {primaryAction.label}
          </Button>
        )}
        {primaryAction?.kind === "open_download_page" && (
          <Button
            type="button"
            variant="primary"
            size="small"
            disabled={openDownloadPage.isPending}
            onClick={() => openDownloadPage.mutate()}
          >
            {primaryAction.label}
          </Button>
        )}
      </div>
    </section>
  );
}
