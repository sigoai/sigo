import type { IDBPDatabase } from "idb";

import type { WorkspaceRole } from "../contract.ts";
import { WORKSPACE_REPLICA_SCHEMA_VERSION } from "../contract/replica-upgrade.ts";
import type { WorkspaceChangeRecord } from "../sync-contract.ts";
import {
  deleteWithFactory,
  openWithFactory,
  readGlobalIndexedDb,
  workspaceSyncDbName,
  type WorkspaceSyncIdbFactory,
} from "./workspace-sync-idb-factory.ts";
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
} from "./workspace-sync-idb-schema.ts";

// Per-Workspace IndexedDB persistence for the local replica, `seq` cursor, outbox entries,
// and multi-tab leader lease (ADR-0059, SIGO-650).
// Database name: `sigo-workspace-sync:v1:<encoded serviceOrigin>:<encoded workspaceId>`.
// Object stores: `meta` (state + leader lease), `rows` (collection entity rows), `outbox` (persisted mutations).

export {
  WORKSPACE_SYNC_IDB_PREFIX,
  WORKSPACE_SYNC_IDB_VERSION,
  deleteWorkspaceSyncReplica,
  readGlobalIndexedDb,
  workspaceSyncDbName,
  type DeleteWorkspaceSyncReplicaOptions,
  type WorkspaceSyncIdbFactory,
} from "./workspace-sync-idb-factory.ts";

/** Storage adapter shape compatible with `@tanstack/offline-transactions` `StorageAdapter`. */
export interface WorkspaceSyncOutboxStorageAdapter {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  setIfAbsent(key: string, value: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  keys(): Promise<string[]>;
  clear(): Promise<void>;
}

export interface WorkspaceSyncPersistedState {
  readonly seq: number;
  readonly replicaVersion?: number | undefined;
  /** Collections included in the snapshot before overlaying any later deltas. */
  readonly snapshotCollections?: readonly string[] | undefined;
  readonly workspaceKey: string;
  readonly role?: WorkspaceRole | null | undefined;
  readonly collections: Readonly<Record<string, readonly Record<string, unknown>[]>>;
}

export interface WorkspaceIndexedDbStore {
  readonly dbName: string;
  readonly outboxStorage: WorkspaceSyncOutboxStorageAdapter;
  loadInitialState(): Promise<WorkspaceSyncPersistedState | null>;
  saveSnapshot(input: {
    readonly seq: number;
    readonly workspaceKey: string;
    readonly role?: WorkspaceRole | null | undefined;
    readonly collections: Readonly<Record<string, readonly Record<string, unknown>[]>>;
  }): Promise<void>;
  saveDelta(input: { readonly seq: number; readonly change: WorkspaceChangeRecord }): Promise<void>;
  saveMetadata(input: {
    readonly workspaceKey: string;
    readonly role?: WorkspaceRole | null | undefined;
  }): Promise<void>;
  tryAcquireLeader(tabId: string, leaseMs: number, force?: boolean): Promise<boolean>;
  renewLeader(tabId: string, leaseMs: number): Promise<boolean>;
  releaseLeader(tabId: string): Promise<void>;
  clear(): Promise<void>;
  close(): void;
}

export interface CreateIndexedDbWorkspaceStorageOptions {
  readonly workspaceId: string;
  readonly serviceOrigin: string;
  readonly dbName?: string | undefined;
  readonly indexedDB?: WorkspaceSyncIdbFactory | undefined;
  readonly now?: (() => number) | undefined;
}

/** Creates an `idb`-backed IndexedDB store for one Workspace's local replica, outbox, and leader lease. */
export function createIndexedDbWorkspaceStorage(
  options: CreateIndexedDbWorkspaceStorageOptions,
): WorkspaceIndexedDbStore {
  const rawFactory = options.indexedDB ?? readGlobalIndexedDb();
  if (!rawFactory) {
    throw new Error("IndexedDB is not available in this runtime.");
  }
  const factory: WorkspaceSyncIdbFactory = rawFactory;
  const dbName = options.dbName ?? workspaceSyncDbName(options.serviceOrigin, options.workspaceId);
  const now = options.now ?? (() => Date.now());

  let dbPromise: Promise<IDBPDatabase> | null = null;

  function resetHandle(): void {
    dbPromise = null;
  }

  function getDb(): Promise<IDBPDatabase> {
    if (!dbPromise) {
      dbPromise = openWithFactory(factory, dbName, resetHandle);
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

  const outboxStorage: WorkspaceSyncOutboxStorageAdapter = {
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
    async setIfAbsent(key: string, value: string): Promise<boolean> {
      const db = await getDb();
      const tx = db.transaction(OUTBOX_STORE, "readwrite");
      const exists = await tx.store.getKey(key);
      if (exists === undefined) await tx.store.add({ key, value });
      await tx.done;
      return exists === undefined;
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
    async loadInitialState(): Promise<WorkspaceSyncPersistedState | null> {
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

      const parsedState = storedMetaStateSchema.safeParse(rawState);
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
        ...(parsedState.data.replicaVersion !== undefined && {
          replicaVersion: parsedState.data.replicaVersion,
        }),
        snapshotCollections,
        workspaceKey: parsedState.data.workspaceKey,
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
      const existing = storedMetaStateSchema.safeParse(existingRaw);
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
          workspaceId: options.workspaceId,
          workspaceKey: input.workspaceKey,
          seq: input.seq,
          replicaVersion: WORKSPACE_REPLICA_SCHEMA_VERSION,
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
      const existing = storedMetaStateSchema.safeParse(existingRaw);
      await metaStore.put({
        key: META_STATE_KEY,
        workspaceId: options.workspaceId,
        workspaceKey: existing.success ? existing.data.workspaceKey : "",
        seq: existing.success ? Math.max(existing.data.seq, input.seq) : input.seq,
        ...(existing.success &&
          existing.data.replicaVersion !== undefined && {
            replicaVersion: existing.data.replicaVersion,
          }),
        ...(existing.success && existing.data.role !== undefined && { role: existing.data.role }),
        updatedAt: now(),
      });
      await tx.done;
    },

    async saveMetadata(input): Promise<void> {
      const db = await getDb();
      const tx = db.transaction(META_STORE, "readwrite");
      const existingRaw: unknown = await tx.store.get(META_STATE_KEY);
      const existing = storedMetaStateSchema.safeParse(existingRaw);
      const nextRole =
        input.role !== undefined ? input.role : existing.success ? existing.data.role : null;
      await tx.store.put({
        key: META_STATE_KEY,
        workspaceId: options.workspaceId,
        workspaceKey: input.workspaceKey,
        seq: existing.success ? existing.data.seq : 0,
        ...(existing.success &&
          existing.data.replicaVersion !== undefined && {
            replicaVersion: existing.data.replicaVersion,
          }),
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
      await deleteWithFactory(factory, dbName);
    },

    close(): void {
      void closeHandle();
    },
  };
}
