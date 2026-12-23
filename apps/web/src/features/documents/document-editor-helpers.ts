import type {
  CollabAwarenessUser,
  CollabDocumentSession,
  CollabSyncState,
} from "@sigo/collab/client";
import { COLLAB_MAX_STATE_BYTES, COLLAB_SIZE_WARNING_THRESHOLD_BYTES } from "@sigo/collab/schema";
import { documentsCollectionDescriptor } from "@sigo/documents/client";
import type { WorkspaceDocumentListItem } from "@sigo/documents/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";

import { getPendingDocumentCreate } from "./document-create-tracker.ts";
import { upsertWorkspaceDocumentSearchBody } from "./document-search-registry.ts";

// Pure session-lifecycle, optimistic title overlay, and search-index sync helpers for `DocumentEditor`.

export function buildDocumentAwarenessUser(
  name: string,
  color: string,
  accountId: string | null,
): CollabAwarenessUser {
  return {
    name,
    color,
    ...(accountId ? { accountId } : {}),
  };
}

export const INITIAL_DOCUMENT_SYNC_STATE: CollabSyncState = {
  status: "connecting",
  pendingChangesCount: 0,
  syncError: null,
  saveError: null,
  size: {
    bytes: 0,
    maxBytes: COLLAB_MAX_STATE_BYTES,
    warningThresholdBytes: COLLAB_SIZE_WARNING_THRESHOLD_BYTES,
    status: "ok",
  },
};

/**
 * Changes of the open Document the Workspace bar reports as pending. Opening a new Document writes its
 * first empty paragraph; until someone types, creating it is the only change they made, and the
 * Workspace outbox already counts that one.
 */
export function countPendingDocumentChanges(
  session: Pick<CollabDocumentSession, "getPlainText" | "getSyncState" | "getTitle">,
  documentId: string,
): number {
  const isUntouched =
    getPendingDocumentCreate(documentId) !== undefined &&
    session.getPlainText().trim() === "" &&
    session.getTitle().trim() === "";
  return isUntouched ? 0 : session.getSyncState().pendingChangesCount;
}

export interface LocalTitleOverlay {
  readonly title: string;
  readonly baselineLastEditedAt: number | null;
}

const LOCAL_TITLE_OVERLAY_PREFIX = "local-title:";
const CLOSE_SYNC_FLUSH_TIMEOUT_MS = 4_000;
const CLOSE_SYNC_SETTLE_DELAY_MS = 50;

export async function closeDocumentSessionGracefully(
  session: CollabDocumentSession,
  pendingCreate: Promise<void> | undefined,
  hadLocalEdit: boolean,
  isOffline: boolean,
): Promise<void> {
  if (!hadLocalEdit || isOffline) {
    await session.destroy();
    return;
  }
  await session.flushPersistence();
  if (pendingCreate) {
    await pendingCreate;
  }
  session.setOnline(true);
  await Promise.race([
    session.synced.catch(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, CLOSE_SYNC_FLUSH_TIMEOUT_MS)),
  ]);
  await new Promise<void>((resolve) => setTimeout(resolve, CLOSE_SYNC_SETTLE_DELAY_MS));
  await session.destroy();
}

export function applyOptimisticDocumentTitle(
  syncSession: WorkspaceSyncSession,
  documentId: string,
  title: string,
): void {
  const collection = syncSession.getCollection(documentsCollectionDescriptor);
  const overlayKey = `${LOCAL_TITLE_OVERLAY_PREFIX}${documentId}`;
  collection.clearOptimistic(overlayKey);
  collection.applyOptimisticPatch(overlayKey, documentId, { title });
}

export function finalizeLocalTitleOverlay(
  syncSession: WorkspaceSyncSession,
  documentId: string,
  pendingOverlay: LocalTitleOverlay | null,
): void {
  const collection = syncSession.getCollection(documentsCollectionDescriptor);
  const overlayKey = `${LOCAL_TITLE_OVERLAY_PREFIX}${documentId}`;
  if (!pendingOverlay) {
    collection.clearOptimistic(overlayKey);
    return;
  }
  // Keep the local title visible until the server row catches up with it, then step aside cleanly.
  collection.clearOptimistic(overlayKey);
  const current = collection.get(documentId);
  if (current?.title === pendingOverlay.title) return;
  // Re-baseline on the current row because a create acknowledgement may have landed after the first edit.
  let baselineLastEditedAt = current?.lastEditedAt ?? pendingOverlay.baselineLastEditedAt;
  const applyOverlay = () =>
    collection.applyOptimisticPatch(overlayKey, documentId, { title: pendingOverlay.title }, [
      { field: "lastEditedAt", op: "eq", value: baselineLastEditedAt },
    ]);
  applyOverlay();
  let checking = false;
  const unsubscribe = collection.subscribe(() => {
    if (checking) return;
    const row = collection.get(documentId);
    if (!row || row.deletedAt !== null || row.lastEditedAt === baselineLastEditedAt) return;
    // Re-evaluate against the synced row after clearing our overlay, since collection notifications
    // also fire for unrelated rows and for a late create acknowledgement.
    checking = true;
    collection.clearOptimistic(overlayKey);
    const synced = collection.get(documentId);
    const caughtUp =
      !synced ||
      synced.deletedAt !== null ||
      synced.title === pendingOverlay.title ||
      (synced.title.trim().length > 0 && pendingOverlay.title.trim().length > 0);
    if (caughtUp) {
      unsubscribe();
    } else {
      baselineLastEditedAt = synced.lastEditedAt;
      applyOverlay();
    }
    checking = false;
  });
}

export function subscribeDocumentSearchIndex(
  workspaceId: string,
  collabSession: CollabDocumentSession,
  getLatestDocument: () => WorkspaceDocumentListItem,
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const indexBody = () => {
    const latest = getLatestDocument();
    if (latest.deletedAt !== null) return;
    const liveTitle = collabSession.getTitle().trim();
    upsertWorkspaceDocumentSearchBody(workspaceId, latest.id, collabSession.getPlainText(), {
      title: liveTitle.length > 0 ? liveTitle : latest.title,
      shortId: latest.shortId,
    });
  };
  indexBody();
  void collabSession.synced.then(indexBody).catch(() => undefined);
  const unsubscribe = collabSession.subscribe(() => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      indexBody();
    }, 300);
  });
  return () => {
    if (timer !== null) clearTimeout(timer);
    unsubscribe();
    indexBody();
  };
}
