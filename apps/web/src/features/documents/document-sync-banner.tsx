import type { CollabPersistenceError, CollabSizeState, CollabSyncError } from "@sigo/collab/client";
import { AlertTriangle } from "lucide-react";

// Non-dismissible sync-error, save-error, and 512 KB size-limit banners rendered above the
// Document title via `DocumentEditor`'s `bannerSlot` (Decision 0077, ADR-0069, DeskWorkspaceDocuments).

export interface DocumentSyncBannerProps {
  readonly isOffline: boolean;
  readonly isDesktop: boolean;
  readonly pendingChangesCount: number;
  readonly syncError: CollabSyncError | null;
  readonly saveError: CollabPersistenceError | null;
  readonly size: CollabSizeState;
  readonly sizeRejected?: boolean | undefined;
  readonly retrying: boolean;
  readonly onRetrySync: () => void;
  readonly onRetrySave: () => void;
}

function formatSyncErrorTitle(pendingChangesCount: number): string {
  if (pendingChangesCount === 1) return "1 change not synced";
  if (pendingChangesCount > 1) return `${String(pendingChangesCount)} changes not synced`;
  return "Changes not synced";
}

function formatSaveErrorBody(error: CollabPersistenceError, isDesktop: boolean): string {
  if (error.code === "quota_exceeded") {
    return isDesktop
      ? "Editing is paused. This computer is out of disk space."
      : "Editing is paused. Storage in this browser is full.";
  }
  return isDesktop
    ? "Editing is paused. Changes could not be saved on this computer."
    : "Editing is paused. Changes could not be saved in this browser.";
}

export function DocumentSyncBanner({
  isOffline,
  isDesktop,
  pendingChangesCount,
  syncError,
  saveError,
  size,
  sizeRejected = false,
  retrying,
  onRetrySync,
  onRetrySave,
}: DocumentSyncBannerProps) {
  const showSaveError = saveError !== null;
  const showSyncError = !showSaveError && !isOffline && syncError !== null;
  const isSizeExceeded = sizeRejected || size.status === "exceeded";
  const isSizeApproaching = !isSizeExceeded && size.status === "approaching";

  if (!showSaveError && !showSyncError && !isSizeExceeded && !isSizeApproaching) {
    return null;
  }

  const deviceLocation = isDesktop ? "on this computer" : "in this browser";
  const usedKb = Math.max(1, Math.round(size.bytes / 1024));
  const maxKb = Math.round(size.maxBytes / 1024);

  return (
    <div data-slot="document-status-banners" className="flex flex-col">
      {showSaveError && (
        <div
          role="alert"
          data-slot="document-save-error-banner"
          className="mb-5 flex items-center gap-3 rounded-card bg-status-attention-dim px-3 py-2.5 ring-1 ring-line-hair ring-inset"
        >
          <AlertTriangle
            aria-hidden="true"
            className="size-4 flex-none text-danger"
            strokeWidth={1.5}
          />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="text-body font-semibold text-fg">Changes cannot be saved</span>
            <span className="text-label text-fg-muted">
              {formatSaveErrorBody(saveError, isDesktop)}
            </span>
          </div>
          <button
            type="button"
            disabled={retrying}
            onClick={onRetrySave}
            className="inline-flex h-7 flex-none cursor-pointer items-center rounded-capsule border-0 bg-fill-primary px-3.5 text-body font-semibold text-fg-on-primary outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-wait disabled:opacity-60"
          >
            Retry
          </button>
        </div>
      )}

      {showSyncError && (
        <div
          role="status"
          data-slot="document-sync-error-banner"
          className="mb-5 flex items-center gap-3 rounded-card bg-status-attention-dim px-3 py-2.5 ring-1 ring-line-hair ring-inset"
        >
          <AlertTriangle
            aria-hidden="true"
            className="size-4 flex-none text-danger"
            strokeWidth={1.5}
          />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="text-body font-semibold text-fg">
              {formatSyncErrorTitle(pendingChangesCount)}
            </span>
            <span className="text-label text-fg-muted">
              Keep editing. Changes are saved {deviceLocation} and sync when you retry.
            </span>
          </div>
          <button
            type="button"
            disabled={retrying}
            onClick={onRetrySync}
            className="inline-flex h-7 flex-none cursor-pointer items-center rounded-capsule border-0 bg-fill-primary px-3.5 text-body font-semibold text-fg-on-primary outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-wait disabled:opacity-60"
          >
            Retry
          </button>
        </div>
      )}

      {isSizeExceeded && (
        <div
          role="alert"
          data-slot="document-size-exceeded-banner"
          className="mb-5 flex items-center gap-3 rounded-card bg-status-attention-dim px-3 py-2.5 ring-1 ring-line-hair ring-inset"
        >
          <AlertTriangle
            aria-hidden="true"
            className="size-4 flex-none text-danger"
            strokeWidth={1.5}
          />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="text-body font-semibold text-fg">Document size limit reached</span>
            <span className="text-label text-fg-muted">
              This Document has reached the {String(maxKb)} KB size limit. Remove content before
              adding more.
            </span>
          </div>
        </div>
      )}

      {isSizeApproaching && (
        <div
          role="status"
          data-slot="document-size-approaching-banner"
          className="mb-5 flex items-center gap-3 rounded-card bg-status-attention-dim px-3 py-2.5 ring-1 ring-line-hair ring-inset"
        >
          <AlertTriangle
            aria-hidden="true"
            className="size-4 flex-none text-status-attention"
            strokeWidth={1.5}
          />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="text-body font-semibold text-fg">
              Approaching the {String(maxKb)} KB size limit
            </span>
            <span className="text-label text-fg-muted">
              {String(usedKb)} KB of {String(maxKb)} KB used. Split long sections into another
              Document before you hit the limit.
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
