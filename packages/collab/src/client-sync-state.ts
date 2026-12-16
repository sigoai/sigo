import type {
  CollabConnectionStatus,
  CollabPersistenceError,
  CollabSizeState,
  CollabSyncError,
  CollabSyncState,
} from "./client-support.ts";
// Sync, persistence-error, pending-change, and size-limit state tracker for openCollabDocument.
import {
  COLLAB_MAX_STATE_BYTES,
  COLLAB_SIZE_WARNING_THRESHOLD_BYTES,
  getCollabSizeStatus,
  type CollabSizeStatus,
} from "./schema.ts";

export function isQuotaExceededError(error: unknown): boolean {
  if (typeof DOMException !== "undefined" && error instanceof DOMException) {
    return (
      error.name === "QuotaExceededError" ||
      error.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
      error.code === 22 ||
      error.code === 1014
    );
  }
  if (error instanceof Error) {
    return error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED";
  }
  return false;
}

export function classifyPersistenceError(error: unknown): CollabPersistenceError {
  const message =
    error instanceof Error && error.message.trim().length > 0
      ? error.message
      : isQuotaExceededError(error)
        ? "Local storage quota exceeded."
        : "Could not save changes to local storage.";
  return {
    code: isQuotaExceededError(error) ? "quota_exceeded" : "storage_error",
    message,
  };
}

export interface CollabSyncStateTrackerOptions {
  readonly maxBytes?: number | undefined;
  readonly warningThresholdBytes?: number | undefined;
  readonly notify: () => void;
  readonly onSaveError?: ((error: CollabPersistenceError | null) => void) | undefined;
  readonly onSyncError?: ((error: CollabSyncError | null) => void) | undefined;
  readonly onPendingChangesChange?: ((count: number) => void) | undefined;
}

export interface CollabSyncStateTracker {
  getLocalEditSeq(): number;
  getPendingChangesCount(): number;
  getSaveError(): CollabPersistenceError | null;
  getSyncError(): CollabSyncError | null;
  getSizeState(): CollabSizeState;
  getSnapshot(status: CollabConnectionStatus): CollabSyncState;
  recordLocalEdit(sentOnSyncedSocket: boolean): number;
  recordUnsyncedDiffOnLoad(): void;
  recordPersistSuccess(persistedSeq: number): void;
  recordPersistFailure(error: unknown): CollabPersistenceError;
  recordSyncFailure(error: CollabSyncError): void;
  clearSyncError(): void;
  recordSynced(): void;
  updateStateBytes(bytes: number): void;
  recordServerSizeLimitExceeded(actualBytes?: number): void;
}

export function createCollabSyncStateTracker(
  options: CollabSyncStateTrackerOptions,
): CollabSyncStateTracker {
  const maxBytes = options.maxBytes ?? COLLAB_MAX_STATE_BYTES;
  const warningThresholdBytes =
    options.warningThresholdBytes ?? COLLAB_SIZE_WARNING_THRESHOLD_BYTES;

  let localEditSeq = 0;
  let unsyncedChangesCount = 0;
  let unsavedChangesCount = 0;
  let lastReportedPending = 0;
  let saveError: CollabPersistenceError | null = null;
  let syncError: CollabSyncError | null = null;
  let stateBytes = 0;
  let sizeLimitExceededByServer = false;

  const computePending = (): number =>
    saveError !== null
      ? Math.max(unsyncedChangesCount, unsavedChangesCount, 1)
      : unsyncedChangesCount;

  const emitPendingIfChanged = () => {
    const next = computePending();
    if (next !== lastReportedPending) {
      lastReportedPending = next;
      options.onPendingChangesChange?.(next);
    }
  };

  const getSizeState = (): CollabSizeState => {
    const base = getCollabSizeStatus(stateBytes, maxBytes, warningThresholdBytes);
    const status: CollabSizeStatus =
      sizeLimitExceededByServer || base === "exceeded" ? "exceeded" : base;
    return {
      bytes: stateBytes,
      maxBytes,
      warningThresholdBytes,
      status,
    };
  };

  return {
    getLocalEditSeq: () => localEditSeq,
    getPendingChangesCount: computePending,
    getSaveError: () => saveError,
    getSyncError: () => syncError,
    getSizeState,
    getSnapshot: (status) => ({
      status,
      pendingChangesCount: computePending(),
      syncError,
      saveError,
      size: getSizeState(),
    }),

    recordLocalEdit(sentOnSyncedSocket) {
      localEditSeq += 1;
      unsavedChangesCount += 1;
      if (!sentOnSyncedSocket) {
        unsyncedChangesCount += 1;
      }
      emitPendingIfChanged();
      return localEditSeq;
    },

    recordUnsyncedDiffOnLoad() {
      if (unsyncedChangesCount === 0) {
        unsyncedChangesCount = 1;
        emitPendingIfChanged();
        options.notify();
      }
    },

    recordPersistSuccess(persistedSeq) {
      const hadError = saveError !== null;
      if (hadError) {
        saveError = null;
        options.onSaveError?.(null);
      }
      if (persistedSeq >= localEditSeq) {
        unsavedChangesCount = 0;
      }
      const prevPending = lastReportedPending;
      emitPendingIfChanged();
      if (hadError || prevPending !== lastReportedPending) {
        options.notify();
      }
    },

    recordPersistFailure(error) {
      const nextError = classifyPersistenceError(error);
      saveError = nextError;
      if (unsavedChangesCount === 0) {
        unsavedChangesCount = 1;
      }
      options.onSaveError?.(nextError);
      emitPendingIfChanged();
      options.notify();
      return nextError;
    },

    recordSyncFailure(error) {
      const changed =
        syncError === null || syncError.code !== error.code || syncError.message !== error.message;
      syncError = error;
      if (changed) {
        options.onSyncError?.(error);
        options.notify();
      }
    },

    clearSyncError() {
      if (syncError === null) return;
      syncError = null;
      options.onSyncError?.(null);
      options.notify();
    },

    recordSynced() {
      const hadSyncError = syncError !== null;
      const hadUnsynced = unsyncedChangesCount > 0;
      unsyncedChangesCount = 0;
      syncError = null;
      if (hadSyncError) {
        options.onSyncError?.(null);
      }
      emitPendingIfChanged();
      if (hadSyncError || hadUnsynced) {
        options.notify();
      }
    },

    updateStateBytes(bytes) {
      stateBytes = bytes;
      if (sizeLimitExceededByServer && bytes < maxBytes) {
        sizeLimitExceededByServer = false;
      }
    },

    recordServerSizeLimitExceeded(actualBytes) {
      sizeLimitExceededByServer = true;
      if (actualBytes !== undefined && actualBytes > stateBytes) {
        stateBytes = actualBytes;
      }
      options.notify();
    },
  };
}
