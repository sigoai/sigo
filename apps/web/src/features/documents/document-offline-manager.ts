import {
  collabScopeKey,
  deleteCollabDocumentStorage,
  syncOfflineCollabDocument,
} from "@sigo/collab/client";
import { formatDocumentBodyRoomId } from "@sigo/collab/schema";
import {
  clearAllDocumentOfflineReasons,
  clearWorkspaceDocumentOfflineReasons,
  createWorkspaceDocumentOfflineReasonsStore,
  type DocumentOfflineReasonRecord,
  type WorkspaceDocumentOfflineReasonsStore,
} from "@sigo/documents/client";
import type { WorkspaceDocumentListItem } from "@sigo/documents/contract";
import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";

import { upsertWorkspaceDocumentSearchBody } from "./document-search-registry.ts";

// Per-Workspace manager for device-only `document_offline_reasons`, complete-download gating,
// eviction cleanup (`sigo-collab-docs` + `document_search_index`), and incremental state-vector sync
// (ADR-0069, SIGO-800).

const OFFLINE_SYNC_CONCURRENCY = 4;

const stores = new Map<string, WorkspaceDocumentOfflineReasonsStore>();
const hydrating = new Map<string, Promise<void>>();
const inFlightSyncs = new Map<string, { signal: AbortSignal; task: Promise<boolean> }>();
const workspaceAbortControllers = new Map<string, AbortController>();

const offlineVersionStore = createStore<{ readonly version: number }>(() => ({ version: 0 }));

function bumpVersion(): void {
  offlineVersionStore.setState((state) => ({ version: state.version + 1 }));
}

export function useDocumentOfflineVersion(): number {
  return useStore(offlineVersionStore, (state) => state.version);
}

export function getOrCreateDocumentOfflineStore(
  workspaceId: string,
): WorkspaceDocumentOfflineReasonsStore {
  const existing = stores.get(workspaceId);
  if (existing) return existing;
  const created = createWorkspaceDocumentOfflineReasonsStore({
    workspaceId,
    cacheScope: collabScopeKey(workspaceId),
  });
  stores.set(workspaceId, created);
  return created;
}

export function ensureDocumentOfflineReasonsHydrated(workspaceId: string): Promise<void> {
  if (!workspaceId) return Promise.resolve();
  const inFlight = hydrating.get(workspaceId);
  if (inFlight) return inFlight;

  const store = getOrCreateDocumentOfflineStore(workspaceId);
  const task = store
    .hydrate()
    .then(() => {
      if (stores.get(workspaceId) === store) bumpVersion();
    })
    .finally(() => {
      if (stores.get(workspaceId) === store) hydrating.delete(workspaceId);
    });
  hydrating.set(workspaceId, task);
  return task;
}

// A pending open or pin belongs to the store that started it, even if the Workspace is opened again.
async function activeStore(workspaceId: string) {
  const store = getOrCreateDocumentOfflineStore(workspaceId);
  await ensureDocumentOfflineReasonsHydrated(workspaceId);
  return stores.get(workspaceId) === store ? store : undefined;
}

export function isWorkspaceDocumentOfflineHydrated(workspaceId: string): boolean {
  return stores.get(workspaceId)?.isHydrated() ?? false;
}

export function getDocumentOfflineRecord(
  workspaceId: string,
  documentId: string,
): DocumentOfflineReasonRecord | undefined {
  return stores.get(workspaceId)?.get(documentId);
}

export function isDocumentPinnedOffline(workspaceId: string, documentId: string): boolean {
  return stores.get(workspaceId)?.isPinned(documentId) ?? false;
}

export function isDocumentAvailableOfflineReady(workspaceId: string, documentId: string): boolean {
  return stores.get(workspaceId)?.isOfflineReady(documentId) ?? false;
}

function getWorkspaceAbortSignal(workspaceId: string): AbortSignal {
  let controller = workspaceAbortControllers.get(workspaceId);
  if (!controller || controller.signal.aborted) {
    controller = new AbortController();
    workspaceAbortControllers.set(workspaceId, controller);
  }
  return controller.signal;
}

/** Cancels any in-flight background offline downloads for one Workspace (e.g., on going offline). */
export function abortWorkspaceOfflineDownloads(workspaceId: string): void {
  const controller = workspaceAbortControllers.get(workspaceId);
  if (controller) {
    controller.abort();
    workspaceAbortControllers.delete(workspaceId);
  }
}

async function evictUnretainedDocuments(
  workspaceId: string,
  documentIds: readonly string[],
): Promise<void> {
  if (documentIds.length === 0) return;
  await Promise.allSettled(
    documentIds.map(async (documentId) => {
      upsertWorkspaceDocumentSearchBody(workspaceId, documentId, "");
      await deleteCollabDocumentStorage(workspaceId, formatDocumentBodyRoomId(documentId));
    }),
  );
}

function syncKey(workspaceId: string, documentId: string): string {
  return `${collabScopeKey(workspaceId)}/${workspaceId}/${documentId}`;
}

async function syncSingleDocumentBody(options: {
  readonly workspaceId: string;
  readonly document: WorkspaceDocumentListItem;
  readonly serviceOrigin: string;
  readonly getToken: () => Promise<string>;
  readonly signal: AbortSignal;
}): Promise<boolean> {
  const { workspaceId, document: doc, serviceOrigin, getToken, signal } = options;
  if (signal.aborted) return false;
  const key = syncKey(workspaceId, doc.id);
  const existing = inFlightSyncs.get(key);
  if (existing && !existing.signal.aborted) return existing.task;

  const store = getOrCreateDocumentOfflineStore(workspaceId);
  const task = (async (): Promise<boolean> => {
    const before = store.get(doc.id);
    if (!before) return false;
    const wasComplete = before.downloadState === "complete";
    if (!wasComplete) {
      await store.markDownloadState(doc.id, "downloading");
      if (signal.aborted) return false;
      bumpVersion();
    }
    try {
      const result = await syncOfflineCollabDocument({
        workspaceId,
        roomId: formatDocumentBodyRoomId(doc.id),
        serviceOrigin,
        getToken,
        signal,
      });
      if (signal.aborted) return false;

      // Re-check retention in case the user unpinned this Document while download was in flight.
      if (!store.get(doc.id)) {
        await evictUnretainedDocuments(workspaceId, [doc.id]);
        return false;
      }

      await store.markDownloadState(doc.id, "complete", { syncedAt: Date.now() });
      if (signal.aborted || stores.get(workspaceId) !== store) return false;
      if (!wasComplete || result.changed) {
        const effectiveTitle = result.title.trim().length > 0 ? result.title : doc.title;
        upsertWorkspaceDocumentSearchBody(workspaceId, doc.id, result.plainText, {
          title: effectiveTitle,
          shortId: doc.shortId,
        });
      }
      bumpVersion();
      return true;
    } catch {
      // Interrupted or failed download NEVER marks `"complete"`; already-complete copies stay intact.
      return false;
    }
  })().finally(() => {
    if (inFlightSyncs.get(key)?.task === task) inFlightSyncs.delete(key);
  });

  inFlightSyncs.set(key, { signal, task });
  return task;
}

async function runBoundedDocumentSyncs(options: {
  readonly workspaceId: string;
  readonly documents: readonly WorkspaceDocumentListItem[];
  readonly serviceOrigin: string;
  readonly getToken: () => Promise<string>;
  readonly signal?: AbortSignal | undefined;
}): Promise<void> {
  if (!options.serviceOrigin || options.documents.length === 0) return;
  // A batch must never take the replacement controller after an offline transition.
  const workspaceSignal = getWorkspaceAbortSignal(options.workspaceId);
  const signal =
    options.signal && typeof AbortSignal.any === "function"
      ? AbortSignal.any([workspaceSignal, options.signal])
      : (options.signal ?? workspaceSignal);
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < options.documents.length) {
      if (signal.aborted) return;
      const doc = options.documents[cursor];
      cursor += 1;
      if (!doc) continue;
      await syncSingleDocumentBody({
        workspaceId: options.workspaceId,
        document: doc,
        serviceOrigin: options.serviceOrigin,
        getToken: options.getToken,
        signal,
      });
    }
  };
  const count = Math.min(OFFLINE_SYNC_CONCURRENCY, options.documents.length);
  await Promise.all(Array.from({ length: count }, () => worker()));
}

/** Records a Document open (`recent` reason) and marks it `"complete"` immediately if newly created. */
export async function recordDocumentOpenedOffline(
  workspaceId: string,
  documentId: string,
  options?: { readonly markComplete?: boolean | undefined; readonly syncedAt?: number | null },
): Promise<void> {
  if (!workspaceId || !documentId) return;
  const store = await activeStore(workspaceId);
  if (!store) return;
  const result = await store.recordOpened(documentId, {
    ...(options?.markComplete !== undefined && { markComplete: options.markComplete }),
    ...(options?.syncedAt !== undefined && { syncedAt: options.syncedAt }),
  });
  if (stores.get(workspaceId) !== store) return;
  if (!options?.markComplete && result.record.downloadState === "none") {
    await store.markDownloadState(documentId, "downloading");
  }
  if (stores.get(workspaceId) !== store) return;
  bumpVersion();
  await evictUnretainedDocuments(workspaceId, result.evictedDocumentIds);
}

/** Marks a retained Document as completely downloaded and offline-ready after initial sync succeeds. */
export async function markDocumentOfflineDownloadComplete(
  workspaceId: string,
  documentId: string,
  syncedAt: number = Date.now(),
): Promise<void> {
  if (!workspaceId || !documentId) return;
  const store = await activeStore(workspaceId);
  if (!store) return;
  const updated = await store.markDownloadState(documentId, "complete", { syncedAt });
  if (updated && stores.get(workspaceId) === store) bumpVersion();
}

/** Toggles `Available offline` (`pinned`) on a Document, recomputes subtree inheritance, and downloads/evicts. */
export async function toggleDocumentAvailableOffline(options: {
  readonly workspaceId: string;
  readonly documentId: string;
  readonly documents: readonly WorkspaceDocumentListItem[];
  readonly serviceOrigin: string;
  readonly isOffline: boolean;
  readonly getToken: () => Promise<string>;
}): Promise<boolean> {
  const { workspaceId, documentId, documents, serviceOrigin, isOffline, getToken } = options;
  const store = await activeStore(workspaceId);
  if (!store) return false;
  const nextPinned = !store.isPinned(documentId);
  const result = await store.setPinned(documentId, nextPinned, documents);
  if (stores.get(workspaceId) !== store) return false;
  bumpVersion();
  await evictUnretainedDocuments(workspaceId, result.evictedDocumentIds);

  if (stores.get(workspaceId) !== store) return false;
  if (!isOffline && result.needsDownloadIds.length > 0 && serviceOrigin) {
    const byId = new Map(documents.map((doc) => [doc.id, doc]));
    const toDownload = result.needsDownloadIds
      .map((id) => byId.get(id))
      .filter(
        (doc): doc is WorkspaceDocumentListItem => doc !== undefined && doc.deletedAt === null,
      );
    void runBoundedDocumentSyncs({
      workspaceId,
      documents: toDownload,
      serviceOrigin,
      getToken,
    });
  }
  return nextPinned;
}

/** Recomputes `inherited` reasons after tree moves and downloads newly inherited or evicts unretained docs. */
export async function reconcileWorkspaceDocumentOfflineTree(options: {
  readonly workspaceId: string;
  readonly documents: readonly WorkspaceDocumentListItem[];
  readonly serviceOrigin: string;
  readonly isOffline: boolean;
  readonly getToken: () => Promise<string>;
  readonly signal?: AbortSignal | undefined;
}): Promise<void> {
  const { workspaceId, documents, serviceOrigin, isOffline, getToken, signal } = options;
  const store = await activeStore(workspaceId);
  if (!store || signal?.aborted) return;
  const result = await store.reconcileTree(documents);
  if (signal?.aborted || stores.get(workspaceId) !== store) return;
  if (result.changedRecords.length > 0 || result.evictedDocumentIds.length > 0) {
    bumpVersion();
  }
  await evictUnretainedDocuments(workspaceId, result.evictedDocumentIds);
  if (signal?.aborted || stores.get(workspaceId) !== store) return;
  if (!isOffline && result.needsDownloadIds.length > 0 && serviceOrigin) {
    const byId = new Map(documents.map((doc) => [doc.id, doc]));
    const toDownload = result.needsDownloadIds
      .map((id) => byId.get(id))
      .filter(
        (doc): doc is WorkspaceDocumentListItem => doc !== undefined && doc.deletedAt === null,
      );
    void runBoundedDocumentSyncs({
      workspaceId,
      documents: toDownload,
      serviceOrigin,
      getToken,
      signal,
    });
  }
}

/**
 * Incrementally syncs every retained active Document in `workspaceId` using its local Yjs state vector
 * and room generation (skipping unchanged bodies and replaying edits across compaction).
 */
export async function syncRetainedWorkspaceDocuments(options: {
  readonly workspaceId: string;
  readonly documents: readonly WorkspaceDocumentListItem[];
  readonly serviceOrigin: string;
  readonly getToken: () => Promise<string>;
  readonly excludeDocumentIds?: ReadonlySet<string> | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<void> {
  const { workspaceId, documents, serviceOrigin, getToken, excludeDocumentIds, signal } = options;
  if (!workspaceId || !serviceOrigin) return;
  const store = await activeStore(workspaceId);
  if (!store || signal?.aborted) return;
  const activeById = new Map(
    documents.filter((doc) => doc.deletedAt === null).map((doc) => [doc.id, doc]),
  );
  const targets: WorkspaceDocumentListItem[] = [];
  for (const record of store.list()) {
    if (excludeDocumentIds?.has(record.documentId)) continue;
    const doc = activeById.get(record.documentId);
    if (doc) targets.push(doc);
  }
  await runBoundedDocumentSyncs({
    workspaceId,
    documents: targets,
    serviceOrigin,
    getToken,
    signal,
  });
}

/** Erases one Workspace's in-memory and IndexedDB `document_offline_reasons` (revocation/removal). */
export function resetWorkspaceDocumentDownloads(workspaceId: string): void {
  abortWorkspaceOfflineDownloads(workspaceId);
  hydrating.delete(workspaceId);
  stores.delete(workspaceId);
  bumpVersion();
}
export async function eraseWorkspaceDocumentOfflineReasons(workspaceId: string): Promise<void> {
  abortWorkspaceOfflineDownloads(workspaceId);
  hydrating.delete(workspaceId);
  const existing = stores.get(workspaceId);
  stores.delete(workspaceId);
  if (existing) {
    await existing.clear();
  } else {
    await clearWorkspaceDocumentOfflineReasons(workspaceId);
  }
  bumpVersion();
}

/** Erases every Workspace's in-memory and IndexedDB `document_offline_reasons` (Account sign-out). */
export async function eraseAllDocumentOfflineReasons(): Promise<void> {
  for (const controller of workspaceAbortControllers.values()) {
    controller.abort();
  }
  workspaceAbortControllers.clear();
  hydrating.clear();
  stores.clear();
  await clearAllDocumentOfflineReasons();
  bumpVersion();
}
