import { collabScopeKey, listLocalCollabDocumentBodies } from "@sigo/collab/client";
import {
  clearAllDocumentSearchIndexes,
  clearWorkspaceDocumentSearchIndex,
  createWorkspaceDocumentSearchIndex,
  type WorkspaceDocumentSearchIndex,
} from "@sigo/documents/client";
import {
  DOCUMENT_SEARCH_RESULT_LIMIT,
  compareDocumentHits,
  type DocumentSearchHit,
  type WorkspaceDocumentListItem,
} from "@sigo/documents/contract";
import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";

// In-memory registry of per-Workspace MiniSearch Document indexes (ADR-0069, SIGO-797).
// Hydrates persisted `document_search_index` entries and locally cached Yjs bodies (`sigo-collab-docs`)
// lazily without blocking the main thread, and guarantees clean disposal on sign-out or revocation.

const indexes = new Map<string, WorkspaceDocumentSearchIndex>();
const hydratedCollabBodies = new Set<string>();
const hydrating = new Map<string, Promise<void>>();
const deletedDocumentIdsByWorkspace = new Map<string, Set<string>>();

const indexVersionStore = createStore<{ readonly version: number }>(() => ({ version: 0 }));

function bumpVersion(): void {
  indexVersionStore.setState((state) => ({ version: state.version + 1 }));
}

export function useDocumentSearchIndexVersion(): number {
  return useStore(indexVersionStore, (state) => state.version);
}

export function getOrCreateDocumentSearchIndex(workspaceId: string): WorkspaceDocumentSearchIndex {
  const existing = indexes.get(workspaceId);
  if (existing) return existing;
  const created = createWorkspaceDocumentSearchIndex({
    workspaceId,
    cacheScope: collabScopeKey(workspaceId),
  });
  indexes.set(workspaceId, created);
  return created;
}

/**
 * Ensures one Workspace's persisted `document_search_index` and cached `sigo-collab-docs` bodies
 * have been loaded into memory. Safe to call repeatedly; concurrent calls coalesce.
 */
export function ensureDocumentSearchIndexHydrated(workspaceId: string): Promise<void> {
  if (!workspaceId) return Promise.resolve();
  const inFlight = hydrating.get(workspaceId);
  if (inFlight) return inFlight;

  const index = getOrCreateDocumentSearchIndex(workspaceId);
  const task = (async () => {
    await index.hydrate();
    if (indexes.get(workspaceId) !== index) return;
    if (!hydratedCollabBodies.has(workspaceId)) {
      hydratedCollabBodies.add(workspaceId);
      const bodies = await listLocalCollabDocumentBodies(workspaceId).catch(() => []);
      if (indexes.get(workspaceId) !== index) return;
      for (const body of bodies) {
        if (body.plainText.length === 0 && body.title.length === 0) continue;
        if (deletedDocumentIdsByWorkspace.get(workspaceId)?.has(body.documentId)) continue;
        index.upsertBody(
          body.documentId,
          body.plainText,
          body.title.trim().length > 0 ? { title: body.title } : undefined,
        );
      }
    }
    bumpVersion();
  })().finally(() => {
    if (indexes.get(workspaceId) === index) hydrating.delete(workspaceId);
  });

  hydrating.set(workspaceId, task);
  return task;
}

/** Updates one Workspace's MiniSearch index with the latest synced `documents` collection rows. */
export function syncWorkspaceDocumentSearchMetadata(
  workspaceId: string,
  documents: readonly WorkspaceDocumentListItem[],
): void {
  if (!workspaceId) return;
  const deleted = new Set<string>();
  for (const doc of documents) {
    if (doc.deletedAt !== null) deleted.add(doc.id);
  }
  deletedDocumentIdsByWorkspace.set(workspaceId, deleted);
  const index = getOrCreateDocumentSearchIndex(workspaceId);
  index.syncMetadata(documents);
  bumpVersion();
}

/** Updates one Document's cached body plain text in its Workspace's MiniSearch index. */
export function upsertWorkspaceDocumentSearchBody(
  workspaceId: string,
  documentId: string,
  plainText: string,
  metadata?: {
    readonly title?: string | undefined;
    readonly shortId?: string | undefined;
    readonly parentTitle?: string | null | undefined;
  },
): void {
  if (!workspaceId || !documentId) return;
  const index = getOrCreateDocumentSearchIndex(workspaceId);
  index.upsertBody(documentId, plainText, metadata);
  bumpVersion();
}

/** Searches local in-memory MiniSearch indexes across the authorized `workspaceIds`. */
export function searchLocalDocumentIndexes(
  workspaceIds: readonly string[],
  query: string,
  limit: number = DOCUMENT_SEARCH_RESULT_LIMIT,
): DocumentSearchHit[] {
  const hits: DocumentSearchHit[] = [];
  for (const workspaceId of workspaceIds) {
    const index = indexes.get(workspaceId);
    if (!index) continue;
    hits.push(...index.search(query, limit));
  }
  hits.sort(
    (a, b) =>
      compareDocumentHits(a, b) ||
      (a.workspaceId < b.workspaceId ? -1 : a.workspaceId > b.workspaceId ? 1 : 0),
  );
  return hits.slice(0, limit);
}

/** Flushes a Workspace's debounced MiniSearch index to IndexedDB immediately. */
export async function flushWorkspaceDocumentSearchIndex(workspaceId: string): Promise<void> {
  const index = indexes.get(workspaceId);
  if (index) await index.flush();
}

/** Erases one Workspace's in-memory and IndexedDB Document search index (revocation/removal). */
export function resetWorkspaceDocumentSearch(workspaceId: string): void {
  indexes.get(workspaceId)?.dispose();
  indexes.delete(workspaceId);
  hydratedCollabBodies.delete(workspaceId);
  hydrating.delete(workspaceId);
  deletedDocumentIdsByWorkspace.delete(workspaceId);
  bumpVersion();
}
export async function eraseWorkspaceDocumentSearchIndex(workspaceId: string): Promise<void> {
  hydratedCollabBodies.delete(workspaceId);
  hydrating.delete(workspaceId);
  deletedDocumentIdsByWorkspace.delete(workspaceId);
  const existing = indexes.get(workspaceId);
  indexes.delete(workspaceId);
  if (existing) {
    await existing.clear();
    existing.dispose();
  } else {
    await clearWorkspaceDocumentSearchIndex(workspaceId);
  }
  bumpVersion();
}

/** Erases every Workspace's in-memory and IndexedDB Document search index (Account sign-out). */
export async function eraseAllDocumentSearchIndexes(): Promise<void> {
  hydratedCollabBodies.clear();
  hydrating.clear();
  deletedDocumentIdsByWorkspace.clear();
  for (const index of indexes.values()) {
    index.dispose();
  }
  indexes.clear();
  await clearAllDocumentSearchIndexes();
  bumpVersion();
}
