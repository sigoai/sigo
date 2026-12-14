import MiniSearch, { type Options as MiniSearchOptions } from "minisearch";
import { z } from "zod";

import type { WorkspaceDocumentListItem } from "../document-contract.ts";
import { documentIdSchema, documentShortIdFromId, documentShortIdSchema } from "../document-ids.ts";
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
  defaultCancelIdle,
  defaultScheduleIdle,
  getDefaultDocumentSearchPersistence,
  type DocumentSearchIndexPersistencePort,
} from "./document-search-persistence.ts";

// Per-Workspace client MiniSearch index with incremental in-memory updates and idle-debounced
// IndexedDB persistence (ADR-0069, SIGO-797). Uses the exact same `Intl.Segmenter` tokenizer as
// server FTS5 so offline and online search behave consistently without blocking the main thread.

const DEFAULT_DEBOUNCE_MS = 1_000;
const MAX_STORED_BODY_CHARS = 65_536;
const VACUUM_DIRT_COUNT = 50;
const VACUUM_DIRT_FACTOR = 0.25;

interface IndexedDocumentRecord {
  readonly id: string;
  readonly shortId: string;
  readonly title: string;
  readonly parentTitle: string | null;
  readonly body: string;
}

const storedHitSchema = z.object({
  id: documentIdSchema,
  score: z.number(),
  shortId: documentShortIdSchema.optional(),
  title: z.string().optional(),
  parentTitle: z.string().nullable().optional(),
  body: z.string().optional(),
});

const serializedRecordSchema = z.object({
  shortId: documentShortIdSchema,
  title: z.string(),
  parentTitle: z.string().nullable(),
  body: z.string(),
});

function createMiniSearchOptions(): MiniSearchOptions<IndexedDocumentRecord> {
  return {
    idField: "id",
    fields: ["title", "body"],
    storeFields: ["shortId", "title", "parentTitle", "body"],
    tokenize: tokenizeDocumentSearchText,
    processTerm: (term: string) => term,
  };
}

function createFreshMiniSearch(): MiniSearch<IndexedDocumentRecord> {
  return new MiniSearch<IndexedDocumentRecord>(createMiniSearchOptions());
}

function restoreStoredRecords(serializedIndex: string): Map<string, IndexedDocumentRecord> {
  const restored = new Map<string, IndexedDocumentRecord>();
  const rawJson: unknown = JSON.parse(serializedIndex);
  if (typeof rawJson !== "object" || rawJson === null) return restored;
  const storedFields: unknown = Reflect.get(rawJson, "storedFields");
  const documentIds: unknown = Reflect.get(rawJson, "documentIds");
  if (
    typeof storedFields !== "object" ||
    storedFields === null ||
    typeof documentIds !== "object" ||
    documentIds === null
  ) {
    return restored;
  }
  for (const [internalId, rawDocId] of Object.entries(documentIds)) {
    const parsedId = documentIdSchema.safeParse(rawDocId);
    if (!parsedId.success) continue;
    const parsedFields = serializedRecordSchema.safeParse(Reflect.get(storedFields, internalId));
    if (!parsedFields.success) continue;
    restored.set(parsedId.data, { id: parsedId.data, ...parsedFields.data });
  }
  return restored;
}

export interface CreateWorkspaceDocumentSearchIndexOptions {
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

function recordsEqual(a: IndexedDocumentRecord, b: IndexedDocumentRecord): boolean {
  return (
    a.shortId === b.shortId &&
    a.title === b.title &&
    a.parentTitle === b.parentTitle &&
    a.body === b.body
  );
}

function truncateBody(plainText: string): string {
  return plainText.length > MAX_STORED_BODY_CHARS
    ? plainText.slice(0, MAX_STORED_BODY_CHARS)
    : plainText;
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
      if (saved.schemaVersion !== DOCUMENT_SEARCH_INDEX_SCHEMA_VERSION) {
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
      for (const [id, rec] of restoreStoredRecords(saved.serializedIndex)) {
        records.set(id, rec);
      }

      for (const [id, liveRecord] of inFlightRecords) {
        const restoredBody = records.get(id)?.body ?? "";
        applyRecord({
          ...liveRecord,
          body: liveRecord.body.length > 0 ? liveRecord.body : restoredBody,
        });
      }
      for (const [id, pendingBody] of pendingBodies) {
        const existing = records.get(id);
        if (existing && existing.body !== pendingBody) {
          applyRecord({ ...existing, body: pendingBody });
          pendingBodies.delete(id);
        }
      }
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
      const titles = new Map(active.map((doc) => [doc.id, doc.title.trim()]));
      let changed = false;

      // Remove soft-deleted or vanished Documents immediately.
      for (const existingId of records.keys()) {
        if (!activeIds.has(existingId)) {
          if (discardRecord(existingId)) changed = true;
        }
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
      if (disposed) return;
      const body = truncateBody(plainText);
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
        const parsed = storedHitSchema.safeParse(raw);
        if (!parsed.success) continue;
        const tracked = records.get(parsed.data.id);
        const title = parsed.data.title ?? tracked?.title ?? "";
        const shortId =
          parsed.data.shortId ?? tracked?.shortId ?? documentShortIdFromId(parsed.data.id);
        const parentTitle = parsed.data.parentTitle ?? tracked?.parentTitle ?? null;
        const body = parsed.data.body ?? tracked?.body ?? "";
        const matchedTitle = documentTextMatchesAllTokens(title, queryTokens);
        const matchedIn = matchedTitle ? "title" : "body";
        const bodyHasMatch = !matchedTitle || documentTextMatchesAnyToken(body, queryTokens);
        const snippet = bodyHasMatch ? extractDocumentSearchSnippet(body, trimmed) : null;
        hits.push({
          workspaceId,
          documentId: parsed.data.id,
          shortId,
          title,
          parentTitle,
          snippet,
          matchedIn,
          score: parsed.data.score,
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
