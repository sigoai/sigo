import { deleteDB, openDB, wrap, type IDBPDatabase, type IDBPTransaction } from "idb";

import {
  BY_COLLECTION_INDEX,
  BY_PARTITION_INDEX,
  BY_ROW_INDEX,
  BY_WAITING_INDEX,
  META_STORE,
  OUTBOX_STORE,
  ROWS_STORE,
} from "./sync-idb-schema.ts";
import { convertSnapshotRecord } from "./sync-idb-snapshot.ts";

// IndexedDB handle management for the per-scope replica: factory detection, database upgrade, and
// deletion, with a structural subset of `IDBFactory` so Node/Workers typecheck cleanly.

/** Structural subset of `IDBFactory` so non-DOM TypeScript targets (Node/Workers) typecheck cleanly. */
export interface SyncIdbFactory {
  open(name: string, version?: number): unknown;
  deleteDatabase(name: string): unknown;
  databases?(): Promise<readonly { readonly name?: string | undefined }[]>;
}

interface RawIdbOpenRequest {
  result: unknown;
  transaction: unknown;
  error: unknown;
  onupgradeneeded: ((event: unknown) => void) | null;
  onsuccess: ((event: unknown) => void) | null;
  onblocked?: ((event: unknown) => void) | null;
  addEventListener(type: string, listener: (event: unknown) => void): void;
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

function isIdbFactory(value: unknown): value is SyncIdbFactory {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof Reflect.get(value, "open") === "function" &&
    typeof Reflect.get(value, "deleteDatabase") === "function"
  );
}

function isRawIdbRequest(value: unknown): value is RawIdbOpenRequest {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof Reflect.get(value, "addEventListener") === "function"
  );
}

/** Returns `globalThis.indexedDB` when present without relying on DOM ambient types. */
export function readGlobalIndexedDb(): SyncIdbFactory | undefined {
  const candidate: unknown = Reflect.get(globalThis, "indexedDB");
  return isIdbFactory(candidate) ? candidate : undefined;
}

/** Version 2 was never released. */
export const SYNC_IDB_VERSION = 3;

type UpgradeTransaction = IDBPTransaction<unknown, string[], "versionchange">;

function upgradeSyncDb(
  db: IDBPDatabase,
  oldVersion: number,
  transaction: UpgradeTransaction,
): Promise<void> {
  if (!db.objectStoreNames.contains(META_STORE)) {
    db.createObjectStore(META_STORE, { keyPath: "key" });
  }
  if (!db.objectStoreNames.contains(ROWS_STORE)) {
    const store = db.createObjectStore(ROWS_STORE, { keyPath: "pk" });
    store.createIndex(BY_COLLECTION_INDEX, "collection", { unique: false });
  }
  if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
    db.createObjectStore(OUTBOX_STORE, { keyPath: "key" });
  }
  for (const name of [META_STORE, ROWS_STORE]) {
    const store = transaction.objectStore(name);
    if (!store.indexNames.contains(BY_PARTITION_INDEX)) {
      store.createIndex(BY_PARTITION_INDEX, "partitions", { unique: false, multiEntry: true });
    }
  }
  const meta = transaction.objectStore(META_STORE);
  if (!meta.indexNames.contains(BY_ROW_INDEX))
    meta.createIndex(BY_ROW_INDEX, "rows", { unique: false, multiEntry: true });
  const rows = transaction.objectStore(ROWS_STORE);
  if (!rows.indexNames.contains(BY_WAITING_INDEX))
    rows.createIndex(BY_WAITING_INDEX, "waiting", { unique: false });
  return oldVersion === 1 ? convertSnapshotRecord(transaction) : Promise.resolve();
}

function isWrappedDatabase(value: unknown): value is IDBPDatabase {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof Reflect.get(value, "transaction") === "function" &&
    typeof Reflect.get(value, "close") === "function"
  );
}

function isUpgradeTransaction(value: unknown): value is UpgradeTransaction {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof Reflect.get(value, "objectStore") === "function"
  );
}

function wrapDatabase(rawDb: unknown): IDBPDatabase {
  const wrapped: unknown = Reflect.apply(wrap, undefined, [rawDb]);
  if (!isWrappedDatabase(wrapped)) {
    throw new Error("Failed to wrap IndexedDB database handle.");
  }
  return wrapped;
}

export function openWithFactory(
  factory: SyncIdbFactory,
  dbName: string,
  onVersionChange: () => void,
): Promise<IDBPDatabase> {
  const globalFactory = readGlobalIndexedDb();
  if (globalFactory && factory === globalFactory) {
    return openDB(dbName, SYNC_IDB_VERSION, {
      upgrade(db, oldVersion, _newVersion, transaction) {
        return upgradeSyncDb(db, oldVersion, transaction);
      },
      blocking(_currentVersion, _newVersion, event) {
        const database = event.target;
        if (isWrappedDatabase(database)) database.close();
        onVersionChange();
      },
    });
  }

  return new Promise((resolve, reject) => {
    const request = factory.open(dbName, SYNC_IDB_VERSION);
    if (!isRawIdbRequest(request)) {
      reject(new Error(`Invalid IndexedDB open request for ${dbName}`));
      return;
    }
    request.onupgradeneeded = (event) => {
      const transaction: unknown = Reflect.apply(wrap, undefined, [request.transaction]);
      if (!isUpgradeTransaction(transaction)) throw new Error("Failed to upgrade the replica.");
      const oldVersion: unknown = isObject(event) ? Reflect.get(event, "oldVersion") : 0;
      // A failure aborts the transaction, and the request reports it.
      upgradeSyncDb(wrapDatabase(request.result), Number(oldVersion), transaction).catch(() =>
        transaction.abort(),
      );
    };
    request.onsuccess = () => {
      const wrapped = wrapDatabase(request.result);
      wrapped.addEventListener("versionchange", () => {
        wrapped.close();
        onVersionChange();
      });
      resolve(wrapped);
    };
    request.addEventListener("error", () => {
      reject(
        request.error instanceof Error
          ? request.error
          : new Error(`Failed to open Sync IndexedDB: ${dbName}`),
      );
    });
  });
}

export function deleteWithFactory(factory: SyncIdbFactory, dbName: string): Promise<void> {
  const globalFactory = readGlobalIndexedDb();
  if (globalFactory && factory === globalFactory) {
    return deleteDB(dbName);
  }
  return new Promise((resolve, reject) => {
    const request = factory.deleteDatabase(dbName);
    if (!isRawIdbRequest(request)) {
      resolve();
      return;
    }
    request.onsuccess = () => resolve();
    request.onblocked = () => resolve();
    request.addEventListener("error", () => {
      reject(
        request.error instanceof Error
          ? request.error
          : new Error(`Failed to delete Sync IndexedDB: ${dbName}`),
      );
    });
  });
}

export interface DeleteSyncReplicaOptions {
  readonly dbName: string;
  readonly indexedDB?: SyncIdbFactory | undefined;
}

export async function deleteSyncReplica(options: DeleteSyncReplicaOptions): Promise<void> {
  const factory = options.indexedDB ?? readGlobalIndexedDb();
  if (factory) await deleteWithFactory(factory, options.dbName);
}
