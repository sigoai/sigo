import MiniSearch from "minisearch";

import type { WorkspaceDocumentListItem } from "../document-contract.ts";
import { documentShortIdFromId } from "../document-ids.ts";
import {
  documentTextMatchesAllTokens,
  documentTextMatchesAnyToken,
  extractDocumentSearchSnippet,
  tokenizeDocumentSearchText,
} from "../document-search-tokenizer.ts";
import {
  DOCUMENT_SEARCH_RESULT_LIMIT,
  compareDocumentHits,
  type DocumentSearchHit,
} from "../document-search.ts";
import {
  DOCUMENT_SEARCH_INDEX_SCHEMA_VERSION,
  createFreshMiniSearch,
  createMiniSearchOptions,
  defaultCancelIdle,
  defaultScheduleIdle,
  getDefaultDocumentSearchPersistence,
  parseStoredSearchHit,
  recordsEqual,
  restoreStoredRecords,
  truncateSearchBody,
  type DocumentSearchIndexPersistencePort,
  type IndexedDocumentRecord,
} from "./document-search-persistence.ts";

// Per-Workspace client MiniSearch index with incremental in-memory updates and idle-debounced
// IndexedDB persistence (ADR-0069, SIGO-797). Uses the exact same `Intl.Segmenter` tokenizer as
// server FTS5 so offline and online search behave consistently without blocking the main thread.

const DEFAULT_DEBOUNCE_MS = 1_000;
const VACUUM_DIRT_COUNT = 50;
const VACUUM_DIRT_FACTOR = 0.25;

export interface CreateWorkspaceDocumentSearchIndexOptions {
  readonly cacheScope?: string;
  readonly workspaceId: string;
  /** Pass `null` for an in-memory-only index (e.g., unit tests without IndexedDB). */
  readonly persistence?: DocumentSearchIndexPersistencePort | null | undefined;
  readonly debounceMs?: number | undefined;
  readonly scheduleIdle?: ((callback: () => void) => number) | undefined;
  readonly cancelIdle?: ((handle: number) => void) | undefined;
  readonly now?: (() => number) | undefined;
}

export interface WorkspaceDocumentSearchIndex {
  readonly workspaceId: string;
  hydrate(): Promise<void>;
  syncMetadata(documents: readonly WorkspaceDocumentListItem[]): void;
  upsertBody(
    documentId: string,
    plainText: string,
    metadata?: {
      readonly title?: string | undefined;
      readonly shortId?: string | undefined;
      readonly parentTitle?: string | null | undefined;
    },
  ): void;
  removeDocument(documentId: string): void;
  search(query: string, limit?: number): DocumentSearchHit[];
  flush(): Promise<void>;
  clear(): Promise<void>;
  dispose(): void;
}

/** Creates a per-Workspace MiniSearch Document index with idle-debounced IndexedDB persistence. */
export function createWorkspaceDocumentSearchIndex(
  options: CreateWorkspaceDocumentSearchIndexOptions,
): WorkspaceDocumentSearchIndex {
  const { workspaceId } = options;
  const persistence =
    options.persistence === null
      ? null
      : (options.persistence ?? getDefaultDocumentSearchPersistence());
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const scheduleIdle = options.scheduleIdle ?? defaultScheduleIdle;
  const cancelIdle = options.cancelIdle ?? defaultCancelIdle;
  const now = options.now ?? (() => Date.now());

  let miniSearch = createFreshMiniSearch();
  const records = new Map<string, IndexedDocumentRecord>();
  const pendingBodies = new Map<string, string>();
  const deletedIds = new Set<string>();
  let syncedActiveIds: Set<string> | null = null;
  let hydrated = false;
  let hydratePromise: Promise<void> | null = null;
  let dirty = false;
  let disposed = false;
  let generation = 0;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let idleHandle: number | null = null;
  let writeChain: Promise<void> = Promise.resolve();

  function cancelScheduledPersist(): void {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (idleHandle !== null) {
      cancelIdle(idleHandle);
      idleHandle = null;
    }
  }

  function applyRecord(next: IndexedDocumentRecord): boolean {
    const existing = records.get(next.id);
    if (existing && recordsEqual(existing, next)) return false;
    records.set(next.id, next);
    if (miniSearch.has(next.id)) {
      miniSearch.replace(next);
    } else {
      miniSearch.add(next);
    }
    return true;
  }

  function isBlockedDocument(documentId: string): boolean {
    return (
      deletedIds.has(documentId) || (syncedActiveIds !== null && !syncedActiveIds.has(documentId))
    );
  }

  function discardRecord(documentId: string): boolean {
    const existed = records.delete(documentId);
    pendingBodies.delete(documentId);
    if (miniSearch.has(documentId)) {
      miniSearch.discard(documentId);
      return true;
    }
    return existed;
  }

  function enqueuePersist(): Promise<void> {
    if (!persistence || disposed || !dirty) return writeChain;
    const writeGen = generation;
    dirty = false;
    const timestamp = now();
    writeChain = writeChain
      .then(async () => {
        if (disposed || writeGen !== generation) return;
        if (
          miniSearch.dirtCount >= VACUUM_DIRT_COUNT &&
          miniSearch.dirtFactor >= VACUUM_DIRT_FACTOR
        ) {
          await miniSearch.vacuum();
        }
        if (disposed || writeGen !== generation) return;
        const serializedIndex = JSON.stringify(miniSearch.toJSON());
        await persistence.save({
          cacheScope: options.cacheScope,
          workspaceId,
          schemaVersion: DOCUMENT_SEARCH_INDEX_SCHEMA_VERSION,
          serializedIndex,
          updatedAt: timestamp,
        });
      })
      .catch(() => {
        // Non-fatal IndexedDB persistence failure: in-memory search remains fully functional.
      });
    return writeChain;
  }

  function markDirty(): void {
    if (!persistence || disposed) return;
    dirty = true;
    cancelScheduledPersist();
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (disposed || !dirty) return;
      idleHandle = scheduleIdle(() => {
        idleHandle = null;
        void enqueuePersist();
      });
    }, debounceMs);
  }

  async function runHydrate(): Promise<void> {
    if (!persistence || disposed) {
      hydrated = true;
      return;
    }
    const loadGen = generation;
    try {
      const saved = await persistence.load(workspaceId);
      if (disposed || loadGen !== generation || !saved) {
        hydrated = true;
        return;
      }
      if (
        saved.cacheScope !== options.cacheScope ||
        saved.schemaVersion !== DOCUMENT_SEARCH_INDEX_SCHEMA_VERSION
      ) {
        hydrated = true;
        return;
      }
      const loaded = MiniSearch.loadJSON<IndexedDocumentRecord>(
        saved.serializedIndex,
        createMiniSearchOptions(),
      );
      const inFlightRecords = new Map(records);
      miniSearch = loaded;
      records.clear();
      let pruned = false;
      for (const [id, rec] of restoreStoredRecords(saved.serializedIndex)) {
        if (isBlockedDocument(id)) {
          if (miniSearch.has(id)) miniSearch.discard(id);
          pruned = true;
          continue;
        }
        records.set(id, rec);
      }

      for (const [id, liveRecord] of inFlightRecords) {
        if (isBlockedDocument(id)) continue;
        const restoredBody = records.get(id)?.body ?? "";
        applyRecord({
          ...liveRecord,
          body: liveRecord.body.length > 0 ? liveRecord.body : restoredBody,
        });
      }
      for (const [id, pendingBody] of pendingBodies) {
        if (isBlockedDocument(id)) {
          pendingBodies.delete(id);
          continue;
        }
        const existing = records.get(id);
        if (existing && existing.body !== pendingBody) {
          applyRecord({ ...existing, body: pendingBody });
          pendingBodies.delete(id);
        }
      }
      if (pruned) markDirty();
      hydrated = true;
    } catch {
      // Corrupt or incompatible persisted index is ignored and rebuilt incrementally.
      hydrated = true;
    }
  }

  return {
    workspaceId,

    hydrate() {
      if (hydrated) return Promise.resolve();
      hydratePromise ??= runHydrate().finally(() => {
        hydratePromise = null;
      });
      return hydratePromise;
    },

    syncMetadata(documents) {
      if (disposed) return;
      const active = documents.filter((doc) => doc.deletedAt === null);
      const activeIds = new Set(active.map((doc) => doc.id));
      syncedActiveIds = activeIds;
      for (const doc of documents) {
        if (doc.deletedAt !== null) deletedIds.add(doc.id);
        else deletedIds.delete(doc.id);
      }
      const titles = new Map(active.map((doc) => [doc.id, doc.title.trim()]));
      let changed = false;

      // Remove soft-deleted or vanished Documents immediately.
      for (const existingId of records.keys()) {
        if (!activeIds.has(existingId)) {
          if (discardRecord(existingId)) changed = true;
        }
      }
      for (const pendingId of pendingBodies.keys()) {
        if (!activeIds.has(pendingId)) pendingBodies.delete(pendingId);
      }

      for (const doc of active) {
        const existing = records.get(doc.id);
        const pendingBody = pendingBodies.get(doc.id);
        if (pendingBody !== undefined) pendingBodies.delete(doc.id);
        const parentTitle = doc.parentId ? (titles.get(doc.parentId) ?? null) : null;
        const next: IndexedDocumentRecord = {
          id: doc.id,
          shortId: doc.shortId,
          title: doc.title,
          parentTitle,
          body: pendingBody ?? existing?.body ?? "",
        };
        if (applyRecord(next)) changed = true;
      }

      if (changed) markDirty();
    },

    upsertBody(documentId, plainText, metadata) {
      if (disposed || isBlockedDocument(documentId)) return;
      const body = truncateSearchBody(plainText);
      const existing = records.get(documentId);
      if (!existing) {
        if (metadata?.title !== undefined) {
          const next: IndexedDocumentRecord = {
            id: documentId,
            shortId: metadata.shortId ?? documentShortIdFromId(documentId),
            title: metadata.title,
            parentTitle: metadata.parentTitle ?? null,
            body,
          };
          if (applyRecord(next)) markDirty();
          return;
        }
        if (pendingBodies.get(documentId) !== body) {
          pendingBodies.set(documentId, body);
        }
        return;
      }
      const next: IndexedDocumentRecord = {
        ...existing,
        ...(metadata?.title !== undefined && { title: metadata.title }),
        ...(metadata?.shortId !== undefined && { shortId: metadata.shortId }),
        ...(metadata?.parentTitle !== undefined && { parentTitle: metadata.parentTitle }),
        body,
      };
      if (applyRecord(next)) markDirty();
    },

    removeDocument(documentId) {
      if (disposed) return;
      deletedIds.add(documentId);
      syncedActiveIds?.delete(documentId);
      if (discardRecord(documentId)) markDirty();
    },

    search(query, limit = DOCUMENT_SEARCH_RESULT_LIMIT) {
      const trimmed = query.trim();
      const queryTokens = tokenizeDocumentSearchText(trimmed);
      if (queryTokens.length === 0) return [];

      const rawResults = miniSearch.search(trimmed, {
        prefix: true,
        combineWith: "AND",
        boost: { title: 3, body: 1 },
      });

      const hits: DocumentSearchHit[] = [];
      for (const raw of rawResults) {
        const parsed = parseStoredSearchHit(raw);
        if (!parsed) continue;
        const tracked = records.get(parsed.id);
        const title = parsed.title ?? tracked?.title ?? "";
        const shortId = parsed.shortId ?? tracked?.shortId ?? documentShortIdFromId(parsed.id);
        const parentTitle = parsed.parentTitle ?? tracked?.parentTitle ?? null;
        const body = parsed.body ?? tracked?.body ?? "";
        const matchedTitle = documentTextMatchesAllTokens(title, queryTokens);
        const matchedIn = matchedTitle ? "title" : "body";
        const bodyHasMatch = !matchedTitle || documentTextMatchesAnyToken(body, queryTokens);
        const snippet = bodyHasMatch ? extractDocumentSearchSnippet(body, trimmed) : null;
        hits.push({
          workspaceId,
          documentId: parsed.id,
          shortId,
          title,
          parentTitle,
          snippet,
          matchedIn,
          score: parsed.score,
        });
      }

      return hits.sort(compareDocumentHits).slice(0, limit);
    },

    async flush() {
      cancelScheduledPersist();
      if (dirty) await enqueuePersist();
      else await writeChain;
    },

    async clear() {
      generation += 1;
      cancelScheduledPersist();
      dirty = false;
      miniSearch = createFreshMiniSearch();
      records.clear();
      pendingBodies.clear();
      deletedIds.clear();
      syncedActiveIds = null;
      if (persistence) {
        await persistence.deleteWorkspace(workspaceId);
      }
    },

    dispose() {
      disposed = true;
      generation += 1;
      cancelScheduledPersist();
      dirty = false;
    },
  };
}
