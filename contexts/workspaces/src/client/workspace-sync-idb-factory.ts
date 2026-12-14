import { deleteDB, openDB, wrap, type IDBPDatabase } from "idb";

import {
  BY_COLLECTION_INDEX,
  META_STORE,
  OUTBOX_STORE,
  ROWS_STORE,
} from "./workspace-sync-idb-schema.ts";

// IndexedDB handle management for the per-Workspace replica: factory detection, database upgrade, and
// deletion, with a structural subset of `IDBFactory` so Node/Workers typecheck cleanly.

/** Structural subset of `IDBFactory` so non-DOM TypeScript targets (Node/Workers) typecheck cleanly. */
export interface WorkspaceSyncIdbFactory {
  open(name: string, version?: number): unknown;
  deleteDatabase(name: string): unknown;
}

interface RawIdbOpenRequest {
  result: unknown;
  error: unknown;
  onupgradeneeded: ((event: unknown) => void) | null;
  onsuccess: ((event: unknown) => void) | null;
  onblocked?: ((event: unknown) => void) | null;
  addEventListener(type: string, listener: (event: unknown) => void): void;
}

function isIdbFactory(value: unknown): value is WorkspaceSyncIdbFactory {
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
export function readGlobalIndexedDb(): WorkspaceSyncIdbFactory | undefined {
  const candidate: unknown = Reflect.get(globalThis, "indexedDB");
  return isIdbFactory(candidate) ? candidate : undefined;
}

export const WORKSPACE_SYNC_IDB_VERSION = 1;
export const WORKSPACE_SYNC_IDB_PREFIX = "sigo-workspace-sync:v1:";

/** Canonical per-Workspace IndexedDB database name scoped by Service origin and Workspace id. */
export function workspaceSyncDbName(serviceOrigin: string, workspaceId: string): string {
  return `${WORKSPACE_SYNC_IDB_PREFIX}${encodeURIComponent(serviceOrigin)}:${encodeURIComponent(workspaceId)}`;
}

function upgradeWrappedWorkspaceSyncDb(db: IDBPDatabase): void {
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
}

function isWrappedDatabase(value: unknown): value is IDBPDatabase {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof Reflect.get(value, "transaction") === "function" &&
    typeof Reflect.get(value, "close") === "function"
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
  factory: WorkspaceSyncIdbFactory,
  dbName: string,
  onVersionChange: () => void,
): Promise<IDBPDatabase> {
  const globalFactory = readGlobalIndexedDb();
  if (globalFactory && factory === globalFactory) {
    return openDB(dbName, WORKSPACE_SYNC_IDB_VERSION, {
      upgrade(db) {
        upgradeWrappedWorkspaceSyncDb(db);
      },
      blocking() {
        onVersionChange();
      },
    });
  }

  return new Promise((resolve, reject) => {
    const request = factory.open(dbName, WORKSPACE_SYNC_IDB_VERSION);
    if (!isRawIdbRequest(request)) {
      reject(new Error(`Invalid IndexedDB open request for ${dbName}`));
      return;
    }
    request.onupgradeneeded = () => {
      upgradeWrappedWorkspaceSyncDb(wrapDatabase(request.result));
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
          : new Error(`Failed to open Workspace sync IndexedDB: ${dbName}`),
      );
    });
  });
}

export function deleteWithFactory(factory: WorkspaceSyncIdbFactory, dbName: string): Promise<void> {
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
          : new Error(`Failed to delete Workspace sync IndexedDB: ${dbName}`),
      );
    });
  });
}

export interface DeleteWorkspaceSyncReplicaOptions {
  readonly workspaceId: string;
  readonly serviceOrigin: string;
  readonly dbName?: string | undefined;
  readonly indexedDB?: WorkspaceSyncIdbFactory | undefined;
}

/** Deletes a Workspace's local IndexedDB replica, cursor, and persisted outbox. */
export async function deleteWorkspaceSyncReplica(
  options: DeleteWorkspaceSyncReplicaOptions,
): Promise<void> {
  const factory = options.indexedDB ?? readGlobalIndexedDb();
  if (!factory) return;
  const dbName = options.dbName ?? workspaceSyncDbName(options.serviceOrigin, options.workspaceId);
  await deleteWithFactory(factory, dbName);
}
