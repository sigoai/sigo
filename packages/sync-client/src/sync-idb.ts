import type { IDBPDatabase } from "idb";

import type { SyncChangeRecord, SyncRole } from "./protocol.ts";
import {
  deleteWithFactory,
  openWithFactory,
  readGlobalIndexedDb,
  type SyncIdbFactory,
} from "./sync-idb-factory.ts";
import { importLegacyReplica, type SyncLegacyReplica } from "./sync-idb-import.ts";
import {
  META_LEADER_KEY,
  META_SNAPSHOT_KEY,
  META_STATE_KEY,
  META_STORE,
  OUTBOX_STORE,
  ROWS_STORE,
  extractItemId,
  isPlainRecord,
  recordSchema,
  rowPrimaryKey,
  storedLeaderLeaseSchema,
  storedMetaStateSchema,
  storedOutboxRecordSchema,
  storedRowRecordSchema,
  storedSnapshotRecordSchema,
} from "./sync-idb-schema.ts";

// IndexedDB persistence for the local replica, cursor, outbox, and multi-tab leader lease.
// Object stores: `meta` (state + leader lease), `rows` (collection entity rows), `outbox` (persisted mutations).

export {
  SYNC_IDB_VERSION,
  deleteSyncReplica,
  readGlobalIndexedDb,
  type DeleteSyncReplicaOptions,
  type SyncIdbFactory,
} from "./sync-idb-factory.ts";

/** Storage adapter shape compatible with `@tanstack/offline-transactions` `StorageAdapter`. */
export interface SyncOutboxStorageAdapter {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  keys(): Promise<string[]>;
  clear(): Promise<void>;
}

export interface SyncPersistedState {
  readonly seq: number;
  /** Collections included in the snapshot before overlaying any later deltas. */
  readonly snapshotCollections?: readonly string[] | undefined;
  readonly scopeKey: string;
  readonly role?: SyncRole | null | undefined;
  readonly collections: Readonly<Record<string, readonly Record<string, unknown>[]>>;
}

export interface SyncIndexedDbStore {
  readonly dbName: string;
  readonly outboxStorage: SyncOutboxStorageAdapter;
  loadInitialState(): Promise<SyncPersistedState | null>;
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
  readonly legacy?: SyncLegacyReplica | undefined;
  readonly metadataFields?: { readonly id: string; readonly key: string } | undefined;
}

export interface CreateIndexedDbSyncStorageOptions extends SyncReplicaOptions {
  readonly scopeId: string;
  readonly dbName: string;
  readonly indexedDB?: SyncIdbFactory | undefined;
  readonly now?: (() => number) | undefined;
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
  const { dbName, legacy } = options;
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
        if (legacy) {
          try {
            await importLegacyReplica(factory, db, legacy);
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

  const outboxStorage: SyncOutboxStorageAdapter = {
    async get(key: string): Promise<string | null> {
      const db = await getDb();
      const raw: unknown = await db.get(OUTBOX_STORE, key);
      if (raw === undefined) return null;
      const parsed = storedOutboxRecordSchema.safeParse(raw);
      return parsed.success ? parsed.data.value : null;
    },
    async set(key: string, value: string): Promise<void> {
      const db = await getDb();
      await db.put(OUTBOX_STORE, { key, value });
    },
    async delete(key: string): Promise<void> {
      const db = await getDb();
      await db.delete(OUTBOX_STORE, key);
    },
    async keys(): Promise<string[]> {
      const db = await getDb();
      const allKeys = await db.getAllKeys(OUTBOX_STORE);
      return allKeys.filter((key): key is string => typeof key === "string");
    },
    async clear(): Promise<void> {
      const db = await getDb();
      await db.clear(OUTBOX_STORE);
    },
  };

  return {
    dbName,
    outboxStorage,
    async loadInitialState(): Promise<SyncPersistedState | null> {
      const db = await getDb();
      const tx = db.transaction([META_STORE, ROWS_STORE], "readonly");
      const metaStore = tx.objectStore(META_STORE);
      const rowsStore = tx.objectStore(ROWS_STORE);
      const [rawState, rawSnapshot, rawRows]: [unknown, unknown, unknown[]] = await Promise.all([
        metaStore.get(META_STATE_KEY),
        metaStore.get(META_SNAPSHOT_KEY),
        rowsStore.getAll(),
      ]);
      await tx.done;

      const parsedState = parseMetaState(rawState);
      if (!parsedState.success) {
        return null;
      }

      const collections: Record<string, Record<string, unknown>[]> = {};
      if (rawSnapshot && typeof rawSnapshot === "object") {
        // Fast structural check for bulk snapshot stored by `saveSnapshot` (avoids 10k Zod parses on cached paint).
        const snapshotCollections = Reflect.get(rawSnapshot, "collections");
        if (snapshotCollections && typeof snapshotCollections === "object") {
          for (const [collection, rawItems] of Object.entries(snapshotCollections)) {
            if (!Array.isArray(rawItems)) continue;
            const list: Record<string, unknown>[] = [];
            for (let i = 0; i < rawItems.length; i += 1) {
              const item: unknown = rawItems[i];
              if (isPlainRecord(item)) {
                list.push(item);
              }
            }
            collections[collection] = list;
          }
        } else {
          const parsedSnap = storedSnapshotRecordSchema.safeParse(rawSnapshot);
          if (parsedSnap.success) {
            for (const [collection, items] of Object.entries(parsedSnap.data.collections)) {
              collections[collection] = [...items];
            }
          }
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
          if (!parsedRow.success) continue;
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
        snapshotCollections,
        scopeKey: parsedState.data.scopeKey,
        ...(parsedState.data.role !== undefined && { role: parsedState.data.role }),
        collections,
      };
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

      // Clear incremental deltas and store the snapshot as a single bulk record for fast 10k-row persistence & hydration.
      const snapshotPayload: Record<string, Record<string, unknown>[]> = {};
      for (const [collection, items] of Object.entries(input.collections)) {
        snapshotPayload[collection] = [...items];
      }
      await Promise.all([
        rowsStore.clear(),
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
      const db = await getDb();
      const tx = db.transaction([META_STORE, ROWS_STORE], "readwrite");
      const metaStore = tx.objectStore(META_STORE);
      const rowsStore = tx.objectStore(ROWS_STORE);
      const { change } = input;
      const pk = rowPrimaryKey(change.collection, change.entityId);

      if (change.op === "delete") {
        // Persist an explicit delete tombstone so deletions override items in the bulk snapshot.
        await rowsStore.put({
          pk,
          collection: change.collection,
          id: change.entityId,
          op: "delete",
          item: null,
        });
      } else {
        const parsedItem = recordSchema.safeParse(change.payload);
        if (parsedItem.success) {
          await rowsStore.put({
            pk,
            collection: change.collection,
            id: change.entityId,
            op: "upsert",
            item: parsedItem.data,
          });
        }
      }

      const existingRaw: unknown = await metaStore.get(META_STATE_KEY);
      const existing = parseMetaState(existingRaw);
      await metaStore.put({
        key: META_STATE_KEY,
        ...writeScopeFields(existing.success ? existing.data.scopeKey : ""),
        seq: existing.success ? Math.max(existing.data.seq, input.seq) : input.seq,
        ...(existing.success && existing.data.role !== undefined && { role: existing.data.role }),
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
