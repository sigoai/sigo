import type { IDBPDatabase } from "idb";
import { z } from "zod";

import type { SyncChangeRecord, SyncRole } from "./protocol.ts";
import {
  deleteWithFactory,
  openWithFactory,
  readGlobalIndexedDb,
  type SyncIdbFactory,
} from "./sync-idb-factory.ts";
import { adoptSupersededOutboxes, type SyncSupersededReplicas } from "./sync-idb-import.ts";
import { createOutboxStorage, type SyncOutboxStorageAdapter } from "./sync-idb-outbox.ts";
import {
  META_DEFERRED_PREFIX,
  META_LEADER_KEY,
  META_SNAPSHOT_KEY,
  META_STATE_KEY,
  META_STORE,
  BY_COLLECTION_INDEX,
  OUTBOX_STORE,
  ROWS_STORE,
  extractItemId,
  isPlainRecord,
  recordSchema,
  rowPrimaryKey,
  storedDeferredChunkSchema,
  storedLeaderLeaseSchema,
  storedMetaStateSchema,
  storedRowRecordSchema,
} from "./sync-idb-schema.ts";
import { readRowId, SyncRowError } from "./sync-row-error.ts";

// IndexedDB persistence for the local replica, cursor, outbox, and multi-tab leader lease.
// Object stores: `meta` (state + leader lease), `rows` (collection entity rows), `outbox` (persisted mutations).

export {
  SYNC_IDB_VERSION,
  deleteSyncReplica,
  readGlobalIndexedDb,
  type DeleteSyncReplicaOptions,
  type SyncIdbFactory,
} from "./sync-idb-factory.ts";

export type { SyncOutboxStorageAdapter } from "./sync-idb-outbox.ts";

export interface SyncPersistedState {
  readonly seq: number;
  /** Collections included in the snapshot before overlaying any later deltas. */
  readonly snapshotCollections?: readonly string[] | undefined;
  /** Those of `snapshotCollections` whose rows come from `readDeferred`, not from `collections`. */
  readonly deferredCollections?: readonly string[] | undefined;
  readonly scopeKey: string;
  readonly role?: SyncRole | null | undefined;
  readonly collections: Readonly<Record<string, readonly Record<string, unknown>[]>>;
  /** Stored records that could not be read. `collections` holds only the readable ones. */
  readonly invalidRows?: readonly SyncRowError[] | undefined;
}

/** Some rows of one deferred collection. */
export interface SyncDeferredRows {
  readonly collection: string;
  readonly items: readonly unknown[];
}

export interface SyncIndexedDbStore {
  readonly dbName: string;
  readonly outboxStorage: SyncOutboxStorageAdapter;
  loadInitialState(): Promise<SyncPersistedState | null>;
  readDeferred(): AsyncIterable<SyncDeferredRows>;
  saveDeferredChunk(input: SyncDeferredRows): Promise<void>;
  finishDeferred(collections: readonly string[]): Promise<void>;
  saveSnapshot(input: {
    readonly seq: number;
    readonly scopeKey: string;
    readonly role?: SyncRole | null | undefined;
    readonly collections: Readonly<Record<string, readonly Record<string, unknown>[]>>;
  }): Promise<void>;
  saveDelta(input: { readonly seq: number; readonly change: SyncChangeRecord }): Promise<void>;
  saveMetadata(input: {
    readonly scopeKey: string;
    readonly role?: SyncRole | null | undefined;
  }): Promise<void>;
  tryAcquireLeader(tabId: string, leaseMs: number, force?: boolean): Promise<boolean>;
  renewLeader(tabId: string, leaseMs: number): Promise<boolean>;
  releaseLeader(tabId: string): Promise<void>;
  clear(): Promise<void>;
  close(): void;
}

export interface SyncReplicaOptions {
  readonly dbName?: string | undefined;
  /** Replicas of this scope from older clients. Their queued changes move here before first use. */
  readonly supersedes?: SyncSupersededReplicas | undefined;
  readonly metadataFields?: { readonly id: string; readonly key: string } | undefined;
}

export interface CreateIndexedDbSyncStorageOptions extends SyncReplicaOptions {
  readonly scopeId: string;
  readonly dbName: string;
  readonly indexedDB?: SyncIdbFactory | undefined;
  readonly now?: (() => number) | undefined;
}

function readStoredText(raw: unknown, key: string): string | null {
  const value = isPlainRecord(raw) ? raw[key] : undefined;
  return typeof value === "string" ? value : null;
}

function invalidRecord(collection: string | null, id: string | null, raw: unknown): SyncRowError {
  const { error } = recordSchema.safeParse(raw);
  return new SyncRowError(collection, id, error ?? new z.ZodError([]));
}

function deferredChunkKey(index: number): string {
  return `${META_DEFERRED_PREFIX}${String(index)}`;
}

function readSnapshotNames(rawSnapshot: unknown): string[] {
  const collections: unknown = isPlainRecord(rawSnapshot) ? rawSnapshot["collections"] : undefined;
  return isPlainRecord(collections) ? Object.keys(collections) : [];
}

/** Creates an IndexedDB store for one scope. */
export function createIndexedDbSyncStorage(
  options: CreateIndexedDbSyncStorageOptions,
): SyncIndexedDbStore {
  const rawFactory = options.indexedDB ?? readGlobalIndexedDb();
  if (!rawFactory) {
    throw new Error("IndexedDB is not available in this runtime.");
  }
  const factory: SyncIdbFactory = rawFactory;
  const { dbName, supersedes } = options;
  const metadataFields = options.metadataFields ?? { id: "scopeId", key: "scopeKey" };
  const writeScopeFields = (key: string): Record<string, string> => ({
    [metadataFields.id]: options.scopeId,
    [metadataFields.key]: key,
  });
  const parseMetaState = (raw: unknown): ReturnType<typeof storedMetaStateSchema.safeParse> => {
    const record = isPlainRecord(raw) ? raw : {};
    return storedMetaStateSchema.safeParse({
      ...record,
      scopeKey: record[metadataFields.key],
    });
  };
  const now = options.now ?? (() => Date.now());

  let dbPromise: Promise<IDBPDatabase> | null = null;
  let invalidated = false;
  let deferredChunks = 0;

  function invalidateHandle(): void {
    // An external deletion may be sign-out. Pending writes must never recreate the old database.
    invalidated = true;
    dbPromise = null;
  }

  function resetHandle(): void {
    dbPromise = null;
  }

  function getDb(): Promise<IDBPDatabase> {
    if (invalidated) return Promise.reject(new Error("The sync replica was removed."));
    if (!dbPromise) {
      dbPromise = openWithFactory(factory, dbName, invalidateHandle).then(async (db) => {
        if (supersedes) {
          try {
            await adoptSupersededOutboxes(factory, db, supersedes);
          } catch (error) {
            db.close();
            resetHandle();
            throw error;
          }
        }
        return db;
      });
    }
    return dbPromise;
  }

  async function closeHandle(): Promise<void> {
    const pending = dbPromise;
    dbPromise = null;
    if (pending) {
      try {
        const db = await pending;
        db.close();
      } catch {
        // Non-fatal: DB open may have already failed or been closed.
      }
    }
  }

  return {
    dbName,
    outboxStorage: createOutboxStorage(getDb),
    async loadInitialState(): Promise<SyncPersistedState | null> {
      const db = await getDb();
      const tx = db.transaction([META_STORE, ROWS_STORE], "readonly");
      const metaStore = tx.objectStore(META_STORE);
      const rowsStore = tx.objectStore(ROWS_STORE);
      const [rawState, rawSnapshot]: [unknown, unknown] = await Promise.all([
        metaStore.get(META_STATE_KEY),
        metaStore.get(META_SNAPSHOT_KEY),
      ]);
      const parsedState = parseMetaState(rawState);
      const deferred = parsedState.data?.deferred?.collections;
      // Leave the rows of deferred collections alone: reading them would delay the first paint.
      const rawRows: unknown[] = deferred
        ? (
            await Promise.all(
              readSnapshotNames(rawSnapshot).map((name) =>
                rowsStore.index(BY_COLLECTION_INDEX).getAll(name),
              ),
            )
          ).flat()
        : await rowsStore.getAll();
      await tx.done;

      if (!parsedState.success) {
        if (rawState === undefined) return null;
        // Without a readable cursor the whole replica is reloaded from the Service.
        return {
          seq: 0,
          scopeKey: "",
          collections: {},
          invalidRows: [new SyncRowError(null, null, parsedState.error)],
        };
      }

      const invalidRows: SyncRowError[] = [];

      const collections: Record<string, Record<string, unknown>[]> = {};
      if (rawSnapshot && typeof rawSnapshot === "object") {
        // Fast structural check for bulk snapshot stored by `saveSnapshot` (avoids 10k Zod parses on cached paint).
        const snapshotCollections: unknown = Reflect.get(rawSnapshot, "collections");
        if (isPlainRecord(snapshotCollections)) {
          for (const [collection, rawItems] of Object.entries(snapshotCollections)) {
            const parsedItems = z.array(z.unknown()).safeParse(rawItems);
            if (!parsedItems.success) {
              invalidRows.push(new SyncRowError(collection, null, parsedItems.error));
              continue;
            }
            const list: Record<string, unknown>[] = [];
            for (const item of parsedItems.data) {
              if (isPlainRecord(item)) list.push(item);
              else invalidRows.push(invalidRecord(collection, null, item));
            }
            collections[collection] = list;
          }
        } else {
          invalidRows.push(invalidRecord(null, null, snapshotCollections));
        }
      }

      const snapshotCollections = Object.keys(collections);
      // Overlay incremental deltas (and remain backward-compatible with legacy per-row records).
      if (rawRows.length > 0) {
        const mapsByCollection = new Map<string, Map<string, Record<string, unknown>>>();
        for (const [collection, items] of Object.entries(collections)) {
          const map = new Map<string, Record<string, unknown>>();
          for (let i = 0; i < items.length; i += 1) {
            const item = items[i];
            if (!item) continue;
            map.set(extractItemId(item, i), item);
          }
          mapsByCollection.set(collection, map);
        }

        for (const rawRow of rawRows) {
          const parsedRow = storedRowRecordSchema.safeParse(rawRow);
          if (!parsedRow.success) {
            invalidRows.push(
              new SyncRowError(
                readStoredText(rawRow, "collection"),
                readRowId(rawRow),
                parsedRow.error,
              ),
            );
            continue;
          }
          let map = mapsByCollection.get(parsedRow.data.collection);
          if (!map) {
            map = new Map<string, Record<string, unknown>>();
            mapsByCollection.set(parsedRow.data.collection, map);
          }
          if (parsedRow.data.op === "delete" || parsedRow.data.item === null) {
            map.delete(parsedRow.data.id);
          } else {
            map.set(parsedRow.data.id, parsedRow.data.item);
          }
        }

        for (const [collection, map] of mapsByCollection) {
          collections[collection] = [...map.values()];
        }
      }

      return {
        seq: parsedState.data.seq,
        snapshotCollections: [...snapshotCollections, ...(deferred ?? [])],
        ...(deferred && { deferredCollections: deferred }),
        scopeKey: parsedState.data.scopeKey,
        ...(parsedState.data.role !== undefined && { role: parsedState.data.role }),
        collections,
        ...(invalidRows.length > 0 && { invalidRows }),
      };
    },

    async *readDeferred(): AsyncGenerator<SyncDeferredRows> {
      const db = await getDb();
      const { deferred } = parseMetaState(await db.get(META_STORE, META_STATE_KEY)).data ?? {};
      if (!deferred) return;
      const changed = new Set<string>();
      const changes: { collection: string; items: unknown[] }[] = [];
      for (const collection of deferred.collections) {
        const items: unknown[] = [];
        const rows: unknown[] = await db.getAllFromIndex(
          ROWS_STORE,
          BY_COLLECTION_INDEX,
          collection,
        );
        for (const raw of rows) {
          const row = storedRowRecordSchema.safeParse(raw);
          if (!row.success) throw new SyncRowError(collection, readRowId(raw), row.error);
          changed.add(row.data.pk);
          if (row.data.op !== "delete" && row.data.item !== null) items.push(row.data.item);
        }
        changes.push({ collection, items });
      }
      // One record at a time, so the page can paint and answer between them.
      for (let index = 0; index < deferred.chunks; index += 1) {
        const raw: unknown = await db.get(META_STORE, deferredChunkKey(index));
        const chunk = storedDeferredChunkSchema.safeParse(raw);
        if (!chunk.success) throw new SyncRowError(null, null, chunk.error);
        const { collection, items } = chunk.data;
        yield {
          collection,
          items: items.filter(
            (item) => !changed.has(rowPrimaryKey(collection, readRowId(item) ?? "")),
          ),
        };
      }
      yield* changes;
    },

    async saveDeferredChunk({ collection, items }): Promise<void> {
      const db = await getDb();
      const key = deferredChunkKey(deferredChunks);
      deferredChunks += 1;
      await db.put(META_STORE, { key, collection, items });
    },

    async finishDeferred(collections): Promise<void> {
      const db = await getDb();
      const tx = db.transaction(META_STORE, "readwrite");
      const existing: unknown = await tx.store.get(META_STATE_KEY);
      if (isPlainRecord(existing)) {
        await tx.store.put({
          ...existing,
          deferred: { collections: [...collections], chunks: deferredChunks },
        });
      }
      await tx.done;
    },

    async saveSnapshot(input): Promise<void> {
      const db = await getDb();
      const tx = db.transaction([META_STORE, ROWS_STORE], "readwrite");
      const metaStore = tx.objectStore(META_STORE);
      const rowsStore = tx.objectStore(ROWS_STORE);
      const existingRaw: unknown = await metaStore.get(META_STATE_KEY);
      const existing = parseMetaState(existingRaw);
      const nextRole =
        input.role !== undefined ? input.role : existing.success ? existing.data.role : null;
      const deferredKeys = (await metaStore.getAllKeys()).filter(
        (key) => typeof key === "string" && key.startsWith(META_DEFERRED_PREFIX),
      );
      deferredChunks = 0;

      // Clear incremental deltas and store the snapshot as a single bulk record for fast 10k-row persistence & hydration.
      const snapshotPayload: Record<string, Record<string, unknown>[]> = {};
      for (const [collection, items] of Object.entries(input.collections)) {
        snapshotPayload[collection] = [...items];
      }
      await Promise.all([
        rowsStore.clear(),
        ...deferredKeys.map((key) => metaStore.delete(key)),
        metaStore.put({
          key: META_SNAPSHOT_KEY,
          collections: snapshotPayload,
        }),
        metaStore.put({
          key: META_STATE_KEY,
          ...writeScopeFields(input.scopeKey),
          seq: input.seq,
          ...(nextRole !== undefined && { role: nextRole }),
          updatedAt: now(),
        }),
      ]);
      await tx.done;
    },

    async saveDelta(input): Promise<void> {
      const payload =
        input.change.op === "delete" ? null : recordSchema.safeParse(input.change.payload);
      if (payload && !payload.success) {
        throw new SyncRowError(input.change.collection, input.change.entityId, payload.error);
      }
      const db = await getDb();
      const tx = db.transaction([META_STORE, ROWS_STORE], "readwrite");
      const metaStore = tx.objectStore(META_STORE);
      const rowsStore = tx.objectStore(ROWS_STORE);
      const { change } = input;
      const pk = rowPrimaryKey(change.collection, change.entityId);

      if (payload === null) {
        // Persist an explicit delete tombstone so deletions override items in the bulk snapshot.
        await rowsStore.put({
          pk,
          collection: change.collection,
          id: change.entityId,
          op: "delete",
          item: null,
        });
      } else {
        await rowsStore.put({
          pk,
          collection: change.collection,
          id: change.entityId,
          op: "upsert",
          item: payload.data,
        });
      }

      const existingRaw: unknown = await metaStore.get(META_STATE_KEY);
      const existing = parseMetaState(existingRaw);
      await metaStore.put({
        key: META_STATE_KEY,
        ...writeScopeFields(existing.success ? existing.data.scopeKey : ""),
        seq: existing.success ? Math.max(existing.data.seq, input.seq) : input.seq,
        ...(existing.success && existing.data.role !== undefined && { role: existing.data.role }),
        ...(existing.success && existing.data.deferred && { deferred: existing.data.deferred }),
        updatedAt: now(),
      });
      await tx.done;
    },

    async saveMetadata(input): Promise<void> {
      const db = await getDb();
      const tx = db.transaction(META_STORE, "readwrite");
      const existingRaw: unknown = await tx.store.get(META_STATE_KEY);
      const existing = parseMetaState(existingRaw);
      const nextRole =
        input.role !== undefined ? input.role : existing.success ? existing.data.role : null;
      await tx.store.put({
        key: META_STATE_KEY,
        ...writeScopeFields(input.scopeKey),
        seq: existing.success ? existing.data.seq : 0,
        ...(nextRole !== undefined && { role: nextRole }),
        ...(existing.success && existing.data.deferred && { deferred: existing.data.deferred }),
        updatedAt: now(),
      });
      await tx.done;
    },

    async tryAcquireLeader(tabId: string, leaseMs: number, force = false): Promise<boolean> {
      const db = await getDb();
      const tx = db.transaction(META_STORE, "readwrite");
      const existingRaw: unknown = await tx.store.get(META_LEADER_KEY);
      const existing = storedLeaderLeaseSchema.safeParse(existingRaw);
      const currentTime = now();
      if (
        !force &&
        existing.success &&
        existing.data.tabId !== tabId &&
        existing.data.expiresAt > currentTime
      ) {
        await tx.done;
        return false;
      }
      await tx.store.put({
        key: META_LEADER_KEY,
        tabId,
        expiresAt: currentTime + leaseMs,
      });
      await tx.done;
      return true;
    },

    async renewLeader(tabId: string, leaseMs: number): Promise<boolean> {
      const db = await getDb();
      const tx = db.transaction(META_STORE, "readwrite");
      const existingRaw: unknown = await tx.store.get(META_LEADER_KEY);
      const existing = storedLeaderLeaseSchema.safeParse(existingRaw);
      if (existing.success && existing.data.tabId !== tabId && existing.data.expiresAt > now()) {
        await tx.done;
        return false;
      }
      await tx.store.put({
        key: META_LEADER_KEY,
        tabId,
        expiresAt: now() + leaseMs,
      });
      await tx.done;
      return true;
    },

    async releaseLeader(tabId: string): Promise<void> {
      const db = await getDb();
      const tx = db.transaction(META_STORE, "readwrite");
      const existingRaw: unknown = await tx.store.get(META_LEADER_KEY);
      const existing = storedLeaderLeaseSchema.safeParse(existingRaw);
      if (existing.success && existing.data.tabId === tabId) {
        await tx.store.delete(META_LEADER_KEY);
      }
      await tx.done;
    },

    async clear(): Promise<void> {
      if (invalidated) return;
      try {
        const db = await getDb();
        const tx = db.transaction([META_STORE, ROWS_STORE, OUTBOX_STORE], "readwrite");
        await tx.objectStore(META_STORE).clear();
        await tx.objectStore(ROWS_STORE).clear();
        await tx.objectStore(OUTBOX_STORE).clear();
        await tx.done;
      } catch {
        // Best-effort clear before deleting the database.
      }
      await closeHandle();
      if (!invalidated) await deleteWithFactory(factory, dbName);
    },

    close(): void {
      void closeHandle();
    },
  };
}
