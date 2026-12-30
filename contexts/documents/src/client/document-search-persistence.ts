import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import MiniSearch, { type Options as MiniSearchOptions } from "minisearch";
import { z } from "zod";

import { documentIdSchema, documentShortIdSchema } from "../document-ids.ts";
import { tokenizeDocumentSearchText } from "../document-search-tokenizer.ts";

// Device-only IndexedDB persistence for per-Workspace MiniSearch Document search indexes
// (ADR-0069, SIGO-797). Database `sigo-document-search` v1, store `document_search_index`, keyed by
// `workspaceId` so Workspace removal/revocation and Account sign-out wipe indexes cleanly.

export const DOCUMENT_SEARCH_INDEX_DB_NAME: string = "sigo-document-search";
export const DOCUMENT_SEARCH_INDEX_DB_VERSION: number = 1;
export const DOCUMENT_SEARCH_INDEX_STORE_NAME = "document_search_index" as const;
export const DOCUMENT_SEARCH_INDEX_SCHEMA_VERSION: number = 1;

const DEFAULT_IDLE_TIMEOUT_MS = 2_000;

export function defaultScheduleIdle(callback: () => void): number {
  const ric: unknown = Reflect.get(globalThis, "requestIdleCallback");
  if (typeof ric === "function") {
    const handle: unknown = Reflect.apply(ric, globalThis, [
      callback,
      { timeout: DEFAULT_IDLE_TIMEOUT_MS },
    ]);
    if (typeof handle === "number") return handle;
  }
  return Number(setTimeout(callback, 0));
}

export function defaultCancelIdle(handle: number): void {
  const cic: unknown = Reflect.get(globalThis, "cancelIdleCallback");
  if (typeof cic === "function") {
    Reflect.apply(cic, globalThis, [handle]);
    return;
  }
  clearTimeout(handle);
}

export interface PersistedDocumentSearchIndex {
  readonly cacheScope?: string | undefined;
  readonly workspaceId: string;
  readonly schemaVersion: number;
  readonly serializedIndex: string;
  readonly updatedAt: number;
}

const persistedIndexRecordSchema = z.object({
  cacheScope: z.string().optional(),
  workspaceId: z.string().min(1),
  schemaVersion: z.number().int().positive(),
  serializedIndex: z.string().min(1),
  updatedAt: z.number().finite(),
});

interface DocumentSearchIdbSchema extends DBSchema {
  document_search_index: {
    key: string;
    value: PersistedDocumentSearchIndex;
  };
}

export interface DocumentSearchIndexPersistencePort {
  load(workspaceId: string): Promise<PersistedDocumentSearchIndex | null>;
  save(record: PersistedDocumentSearchIndex): Promise<void>;
  deleteWorkspace(workspaceId: string): Promise<void>;
  clearAll(): Promise<void>;
}

async function openSearchDb(dbName: string): Promise<IDBPDatabase<DocumentSearchIdbSchema> | null> {
  if (Reflect.get(globalThis, "indexedDB") === undefined) return null;
  return openDB<DocumentSearchIdbSchema>(dbName, DOCUMENT_SEARCH_INDEX_DB_VERSION, {
    upgrade(db) {
      if (!db.objectStoreNames.contains(DOCUMENT_SEARCH_INDEX_STORE_NAME)) {
        db.createObjectStore(DOCUMENT_SEARCH_INDEX_STORE_NAME, { keyPath: "workspaceId" });
      }
    },
  });
}

/** Creates an IndexedDB-backed `DocumentSearchIndexPersistencePort` (`document_search_index`). */
export function createIndexedDbDocumentSearchPersistence(
  dbName: string = DOCUMENT_SEARCH_INDEX_DB_NAME,
): DocumentSearchIndexPersistencePort {
  return {
    async load(workspaceId) {
      const db = await openSearchDb(dbName);
      if (!db) return null;
      try {
        const raw: unknown = await db.get(DOCUMENT_SEARCH_INDEX_STORE_NAME, workspaceId);
        if (raw === undefined) return null;
        const parsed = persistedIndexRecordSchema.safeParse(raw);
        if (!parsed.success || parsed.data.workspaceId !== workspaceId) {
          try {
            await db.delete(DOCUMENT_SEARCH_INDEX_STORE_NAME, workspaceId);
          } catch {
            // Best-effort eviction of corrupt IndexedDB search index record.
          }
          return null;
        }
        return parsed.data;
      } finally {
        db.close();
      }
    },

    async save(record) {
      const db = await openSearchDb(dbName);
      if (!db) return;
      try {
        await db.put(DOCUMENT_SEARCH_INDEX_STORE_NAME, record);
      } finally {
        db.close();
      }
    },

    async deleteWorkspace(workspaceId) {
      const db = await openSearchDb(dbName);
      if (!db) return;
      try {
        await db.delete(DOCUMENT_SEARCH_INDEX_STORE_NAME, workspaceId);
      } finally {
        db.close();
      }
    },

    async clearAll() {
      const db = await openSearchDb(dbName);
      if (!db) return;
      try {
        await db.clear(DOCUMENT_SEARCH_INDEX_STORE_NAME);
      } finally {
        db.close();
      }
    },
  };
}

const defaultPersistence: DocumentSearchIndexPersistencePort =
  createIndexedDbDocumentSearchPersistence();

export function getDefaultDocumentSearchPersistence(): DocumentSearchIndexPersistencePort {
  return defaultPersistence;
}

/** Deletes one Workspace's persisted `document_search_index` entry on removal or revocation. */
export async function clearWorkspaceDocumentSearchIndex(
  workspaceId: string,
  persistence: DocumentSearchIndexPersistencePort = defaultPersistence,
): Promise<void> {
  await persistence.deleteWorkspace(workspaceId);
}

/** Deletes every Workspace's persisted `document_search_index` entry on Account sign-out. */
export async function clearAllDocumentSearchIndexes(
  persistence: DocumentSearchIndexPersistencePort = defaultPersistence,
): Promise<void> {
  await persistence.clearAll();
}

const MAX_STORED_BODY_CHARS = 65_536;

export interface IndexedDocumentRecord {
  readonly id: string;
  readonly shortId: string;
  readonly title: string;
  readonly parentTitle: string | null;
  readonly body: string;
}

export interface StoredSearchHit {
  readonly id: string;
  readonly score: number;
  readonly shortId?: string | undefined;
  readonly title?: string | undefined;
  readonly parentTitle?: string | null | undefined;
  readonly body?: string | undefined;
}

const storedHitSchema = z.object({
  id: documentIdSchema,
  score: z.number(),
  shortId: documentShortIdSchema.optional(),
  title: z.string().optional(),
  parentTitle: z.string().nullable().optional(),
  body: z.string().optional(),
});

export function parseStoredSearchHit(raw: unknown): StoredSearchHit | null {
  const parsed = storedHitSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

const serializedRecordSchema = z.object({
  shortId: documentShortIdSchema,
  title: z.string(),
  parentTitle: z.string().nullable(),
  body: z.string(),
});

export function createMiniSearchOptions(): MiniSearchOptions<IndexedDocumentRecord> {
  return {
    idField: "id",
    fields: ["title", "body"],
    storeFields: ["shortId", "title", "parentTitle", "body"],
    tokenize: tokenizeDocumentSearchText,
    processTerm: (term: string) => term,
  };
}

export function createFreshMiniSearch(): MiniSearch<IndexedDocumentRecord> {
  return new MiniSearch<IndexedDocumentRecord>(createMiniSearchOptions());
}

export function restoreStoredRecords(serializedIndex: string): Map<string, IndexedDocumentRecord> {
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

export function recordsEqual(a: IndexedDocumentRecord, b: IndexedDocumentRecord): boolean {
  return (
    a.shortId === b.shortId &&
    a.title === b.title &&
    a.parentTitle === b.parentTitle &&
    a.body === b.body
  );
}

export function truncateSearchBody(plainText: string): string {
  return plainText.length > MAX_STORED_BODY_CHARS
    ? plainText.slice(0, MAX_STORED_BODY_CHARS)
    : plainText;
}
