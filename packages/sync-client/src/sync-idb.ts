import type { IDBPDatabase } from "idb";

import type { SyncChangeRecord, SyncRole } from "./protocol.ts";
import { createDeferredStorage, readFirstViewRows } from "./sync-idb-deferred.ts";
import {
  deleteWithFactory,
  openWithFactory,
  readGlobalIndexedDb,
  type SyncIdbFactory,
} from "./sync-idb-factory.ts";
import { advanceReplicaGeneration, generationOf, GENERATION_KEY } from "./sync-idb-generation.ts";
import { adoptSupersededOutboxes, type SyncSupersededReplicas } from "./sync-idb-import.ts";
import { createOutboxStorage, type SyncOutboxStorageAdapter } from "./sync-idb-outbox.ts";
import {
  META_LEADER_KEY,
  META_STATE_KEY,
  META_STORE,
  OUTBOX_STORE,
  ROWS_STORE,
  extractItemId,
  isPlainRecord,
  partitionKey,
  readStoredText,
  recordSchema,
  rowPrimaryKey,
  storedLeaderLeaseSchema,
  storedMetaStateSchema,
  storedRowRecordSchema,
} from "./sync-idb-schema.ts";
import { joinSnapshot, readSnapshotRecords, writeSnapshot } from "./sync-idb-snapshot.ts";
import { removeSupersededRows } from "./sync-idb-superseded.ts";
import { createReplicaWriter, type SyncReplicaTransaction } from "./sync-idb-writer.ts";
import type { SyncPartitionStorage } from "./sync-partition-storage.ts";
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
  readonly scopeKey: string;
  readonly role?: SyncRole | null | undefined;
  readonly collections: Readonly<Record<string, readonly Record<string, unknown>[]>>;
  /** Stored records that could not be read. `collections` holds only the readable ones. */
  readonly invalidRows?: readonly SyncRowError[] | undefined;
}

export interface SyncDeltaInput {
  readonly seq: number;
  readonly change: SyncChangeRecord;
  /** The partition of the row. Null for a deletion, and in a collection that has none. */
  readonly partition: string | null;
}

export interface SyncIndexedDbStore {
  readGeneration(): Promise<number>;
  advanceGeneration(generation: number): Promise<void>;
  readonly partitions: SyncPartitionStorage;
  readonly dbName: string;
  readonly outboxStorage: SyncOutboxStorageAdapter;
  loadInitialState(): Promise<SyncPersistedState | null>;
  saveSnapshot(input: {
    readonly seq: number;
    readonly scopeKey: string;
    readonly role?: SyncRole | null | undefined;
    readonly collections: Readonly<Record<string, readonly Record<string, unknown>[]>>;
  }): Promise<void>;
  saveDelta(input: SyncDeltaInput): Promise<void>;
  /** Takes rows that later changes replaced out of the stored snapshot. */
  removeSuperseded(): Promise<void>;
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
  const storedParts = (state: ReturnType<typeof parseMetaState>["data"]) => ({
    ...(state?.snapshot && { snapshot: state.snapshot }),
    ...(state?.deferred && { deferred: state.deferred }),
  });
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

  let generation = 1;
  async function guard(tx: SyncReplicaTransaction) {
    const stored = generationOf(await tx.objectStore(META_STORE).get(GENERATION_KEY));
    if (stored !== generation) throw new Error("The Workspace changed. Reconnect before editing.");
  }
  const writer = createReplicaWriter(getDb, guard);
  const { clear: clearSnapshot, ...partitions } = createDeferredStorage(getDb, writer);

  return {
    partitions,
    dbName,
    outboxStorage: createOutboxStorage(getDb, guard),
    async readGeneration() {
      return generationOf(await (await getDb()).get(META_STORE, GENERATION_KEY));
    },
    async advanceGeneration(next) {
      await advanceReplicaGeneration(await getDb(), next, clearSnapshot);
      generation = next;
    },
    async loadInitialState(): Promise<SyncPersistedState | null> {
      const db = await getDb();
      const tx = db.transaction([META_STORE, ROWS_STORE], "readonly");
      const metaStore = tx.objectStore(META_STORE);
      const rowsStore = tx.objectStore(ROWS_STORE);
      if (generationOf(await metaStore.get(GENERATION_KEY)) !== generation) return null;
      const rawState: unknown = await metaStore.get(META_STATE_KEY);
      const parsedState = parseMetaState(rawState);
      const deferred = parsedState.data?.deferred?.collections;
      const snapshot = parsedState.data?.snapshot ?? { collections: [], chunks: 0 };
      const [records, rawRows] = await Promise.all([
        readSnapshotRecords(metaStore, snapshot),
        readFirstViewRows(rowsStore, deferred && snapshot.collections),
      ]);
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

      const { rows: collections, invalid: invalidRows } = joinSnapshot(snapshot, records);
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
        scopeKey: parsedState.data.scopeKey,
        ...(parsedState.data.role !== undefined && { role: parsedState.data.role }),
        collections,
        ...(invalidRows.length > 0 && { invalidRows }),
      };
    },

    async saveSnapshot(input): Promise<void> {
      const save = async (tx: SyncReplicaTransaction) => {
        const metaStore = tx.objectStore(META_STORE);
        const rowsStore = tx.objectStore(ROWS_STORE);
        const existingRaw: unknown = await metaStore.get(META_STATE_KEY);
        const existing = parseMetaState(existingRaw);
        const nextRole =
          input.role !== undefined ? input.role : existing.success ? existing.data.role : null;

        await Promise.all([rowsStore.clear(), clearSnapshot(metaStore)]);
        const { snapshot, written } = writeSnapshot(metaStore, input.collections);
        await written;
        await metaStore.put({
          key: META_STATE_KEY,
          ...writeScopeFields(input.scopeKey),
          seq: input.seq,
          snapshot,
          ...(nextRole !== undefined && { role: nextRole }),
          updatedAt: now(),
        });
      };
      await writer.write(save, { startsOver: true });
    },

    removeSuperseded: async () => removeSupersededRows(await getDb()),

    saveDelta: (input) =>
      writer.write(async (tx) => {
        const payload =
          input.change.op === "delete" ? null : recordSchema.safeParse(input.change.payload);
        if (payload && !payload.success) {
          throw new SyncRowError(input.change.collection, input.change.entityId, payload.error);
        }
        const metaStore = tx.objectStore(META_STORE);
        const rowsStore = tx.objectStore(ROWS_STORE);
        const { change } = input;
        const pk = rowPrimaryKey(change.collection, change.entityId);

        // An explicit delete tombstone lets a deletion override the item in the bulk snapshot.
        await rowsStore.put({
          pk,
          collection: change.collection,
          id: change.entityId,
          op: payload === null ? "delete" : "upsert",
          item: payload === null ? null : payload.data,
          partitions:
            input.partition === null ? [] : [partitionKey(change.collection, input.partition)],
          waiting: 1,
        });

        const existingRaw: unknown = await metaStore.get(META_STATE_KEY);
        const existing = parseMetaState(existingRaw);
        const storedSeq = existing.data?.seq ?? 0;
        await metaStore.put({
          key: META_STATE_KEY,
          ...writeScopeFields(existing.success ? existing.data.scopeKey : ""),
          seq: writer.isBehind() ? storedSeq : Math.max(storedSeq, input.seq),
          ...(existing.data?.role !== undefined && { role: existing.data.role }),
          ...storedParts(existing.data),
          updatedAt: now(),
        });
      }),

    async saveMetadata(input): Promise<void> {
      const db = await getDb();
      const tx = db.transaction(META_STORE, "readwrite");
      if (generationOf(await tx.store.get(GENERATION_KEY)) !== generation)
        throw new Error("Stale Workspace generation.");
      const existingRaw: unknown = await tx.store.get(META_STATE_KEY);
      const existing = parseMetaState(existingRaw);
      const nextRole =
        input.role !== undefined ? input.role : existing.success ? existing.data.role : null;
      await tx.store.put({
        key: META_STATE_KEY,
        ...writeScopeFields(input.scopeKey),
        seq: existing.success ? existing.data.seq : 0,
        ...(nextRole !== undefined && { role: nextRole }),
        ...storedParts(existing.data),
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
