import {
  buildFilesRootSnapshot,
  createMemoryFilesSnapshotCache,
  FILES_SNAPSHOT_MAX_ROOTS,
  FILES_SNAPSHOT_MAX_ROWS_PER_ROOT,
  parseFilesRootSnapshot,
  pruneFilesSnapshotsLru,
  type FilesRootSnapshot,
  type FilesSnapshotCache,
} from "@sigo/files/client";

// Direct browser IndexedDB implementation of `FilesSnapshotCache` (ADR-0039, ADR-0012, SIGO-426):
// stores ONLY directory structure, Git change marks/summary, expansion state, root metadata, and timestamps
// in database `sigo-files-snapshots` v2 (object store `snapshots`). NEVER stores file contents.
// Enforces 20-root LRU retention and at most 20,000 rows per root, and clears immediately on sign-out or revocation.

export const FILES_SNAPSHOT_IDB_NAME = "sigo-files-snapshots";
export const FILES_SNAPSHOT_IDB_VERSION = 2;
export const FILES_SNAPSHOT_IDB_STORE = "snapshots";

const ENVIRONMENT_INDEX = "byEnvironment";
const ACCESSED_AT_INDEX = "byAccessedAt";

export interface IndexedDbFilesSnapshotCacheOptions {
  readonly dbName?: string | undefined;
  readonly maxRoots?: number | undefined;
  readonly maxRowsPerRoot?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly idb?: IDBFactory | undefined;
}

function keyQuery(value: string): IDBValidKey | IDBKeyRange {
  return typeof IDBKeyRange !== "undefined" ? IDBKeyRange.only(value) : value;
}

function openSnapshotDatabase(idb: IDBFactory, dbName: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = idb.open(dbName, FILES_SNAPSHOT_IDB_VERSION);
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(new Error("Files snapshot upgrade is blocked by another window."));
    };
    request.onupgradeneeded = (event) => {
      const db = request.result;
      // Version 1 has no Service owner. Discard records whose provenance cannot be verified.
      if (event.oldVersion === 1) db.deleteObjectStore(FILES_SNAPSHOT_IDB_STORE);
      if (!db.objectStoreNames.contains(FILES_SNAPSHOT_IDB_STORE)) {
        const store = db.createObjectStore(FILES_SNAPSHOT_IDB_STORE, { keyPath: "rootKey" });
        store.createIndex(ENVIRONMENT_INDEX, "environmentId", { unique: false });
        store.createIndex(ACCESSED_AT_INDEX, "accessedAt", { unique: false });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      if (blocked) db.close();
      else resolve(db);
    };
    request.addEventListener("error", () =>
      reject(request.error ?? new Error("Failed to open Files snapshot IndexedDB.")),
    );
  });
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.addEventListener("error", () =>
      reject(request.error ?? new Error("IndexedDB request failed.")),
    );
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.addEventListener("abort", () =>
      reject(transaction.error ?? new Error("IndexedDB transaction aborted.")),
    );
    transaction.addEventListener("error", () =>
      reject(transaction.error ?? new Error("IndexedDB transaction failed.")),
    );
  });
}

function compareBySavedAt(a: FilesRootSnapshot, b: FilesRootSnapshot): number {
  if (a.savedAt !== b.savedAt) return b.savedAt - a.savedAt;
  if (a.accessedAt !== b.accessedAt) return b.accessedAt - a.accessedAt;
  if (a.rootKey < b.rootKey) return -1;
  if (a.rootKey > b.rootKey) return 1;
  return 0;
}

function compareByAccessedAt(a: FilesRootSnapshot, b: FilesRootSnapshot): number {
  if (a.accessedAt !== b.accessedAt) return b.accessedAt - a.accessedAt;
  if (a.savedAt !== b.savedAt) return b.savedAt - a.savedAt;
  if (a.rootKey < b.rootKey) return -1;
  if (a.rootKey > b.rootKey) return 1;
  return 0;
}

function extractRawKey(record: unknown): string | null {
  if (typeof record !== "object" || record === null) return null;
  const key: unknown = Reflect.get(record, "rootKey");
  return typeof key === "string" && key.length > 0 ? key : null;
}

/** Create a direct-IndexedDB `FilesSnapshotCache` without any third-party wrapper library. */
export function createIndexedDbFilesSnapshotCache(
  options: IndexedDbFilesSnapshotCacheOptions = {},
): FilesSnapshotCache {
  const dbName = options.dbName ?? FILES_SNAPSHOT_IDB_NAME;
  const maxRoots = options.maxRoots ?? FILES_SNAPSHOT_MAX_ROOTS;
  const maxRows = options.maxRowsPerRoot ?? FILES_SNAPSHOT_MAX_ROWS_PER_ROOT;
  const now = options.now ?? (() => Date.now());
  const idb = options.idb ?? (typeof indexedDB !== "undefined" ? indexedDB : undefined);

  if (!idb) {
    return createMemoryFilesSnapshotCache({ maxRoots, maxRowsPerRoot: maxRows, now });
  }
  const factory: IDBFactory = idb;

  async function withDatabase<T>(run: (db: IDBDatabase) => Promise<T>): Promise<T> {
    const db = await openSnapshotDatabase(factory, dbName);
    try {
      return await run(db);
    } finally {
      db.close();
    }
  }

  return {
    async save(snapshot): Promise<void> {
      const sanitized = buildFilesRootSnapshot({
        rootKey: snapshot.rootKey,
        environmentId: snapshot.environmentId,
        terminalKey: snapshot.terminalKey,
        root: snapshot.root,
        computerName: snapshot.computerName,
        isRemoteComputer: snapshot.isRemoteComputer,
        directories: snapshot.directories,
        expandedPaths: snapshot.expandedPaths,
        changes: snapshot.changes,
        savedAt: snapshot.savedAt,
        accessedAt: now(),
        maxRows,
      });

      await withDatabase(async (db) => {
        const tx = db.transaction(FILES_SNAPSHOT_IDB_STORE, "readwrite");
        const store = tx.objectStore(FILES_SNAPSHOT_IDB_STORE);
        const done = transactionDone(tx);
        await requestToPromise(store.put(sanitized));
        const allRaw: unknown[] = await requestToPromise(store.getAll());
        const valid: FilesRootSnapshot[] = [];
        const corruptKeys: string[] = [];
        for (const item of allRaw) {
          const parsed = parseFilesRootSnapshot(item);
          if (parsed) {
            valid.push(parsed);
          } else {
            const corruptKey = extractRawKey(item);
            if (corruptKey) corruptKeys.push(corruptKey);
          }
        }
        const { evictedKeys } = pruneFilesSnapshotsLru(valid, maxRoots);
        for (const key of [...corruptKeys, ...evictedKeys]) {
          store.delete(key);
        }
        await done;
      });
    },

    async load(rootKey): Promise<FilesRootSnapshot | null> {
      return withDatabase(async (db) => {
        const tx = db.transaction(FILES_SNAPSHOT_IDB_STORE, "readwrite");
        const store = tx.objectStore(FILES_SNAPSHOT_IDB_STORE);
        const done = transactionDone(tx);
        const raw: unknown = await requestToPromise(store.get(rootKey));
        if (raw === undefined) {
          await done;
          return null;
        }
        const parsed = parseFilesRootSnapshot(raw);
        if (!parsed) {
          store.delete(rootKey);
          await done;
          return null;
        }
        const touched: FilesRootSnapshot = { ...parsed, accessedAt: now() };
        store.put(touched);
        await done;
        return touched;
      });
    },

    async loadLatestForEnvironment(environmentId, terminalKey): Promise<FilesRootSnapshot | null> {
      return withDatabase(async (db) => {
        const tx = db.transaction(FILES_SNAPSHOT_IDB_STORE, "readwrite");
        const store = tx.objectStore(FILES_SNAPSHOT_IDB_STORE);
        const done = transactionDone(tx);
        const index = store.index(ENVIRONMENT_INDEX);
        const rawList: unknown[] = await requestToPromise(index.getAll(keyQuery(environmentId)));
        const valid: FilesRootSnapshot[] = [];
        for (const item of rawList) {
          const parsed = parseFilesRootSnapshot(item);
          if (parsed) valid.push(parsed);
        }
        if (valid.length === 0) {
          await done;
          return null;
        }
        const preferred = terminalKey
          ? valid.filter((record) => record.terminalKey === terminalKey)
          : [];
        const pool = preferred.length > 0 ? preferred : valid;
        pool.sort(compareBySavedAt);
        const chosen = pool[0];
        if (!chosen) {
          await done;
          return null;
        }
        const touched: FilesRootSnapshot = { ...chosen, accessedAt: now() };
        store.put(touched);
        await done;
        return touched;
      });
    },

    async list(): Promise<readonly FilesRootSnapshot[]> {
      return withDatabase(async (db) => {
        const tx = db.transaction(FILES_SNAPSHOT_IDB_STORE, "readonly");
        const store = tx.objectStore(FILES_SNAPSHOT_IDB_STORE);
        const rawList: unknown[] = await requestToPromise(store.getAll());
        const valid: FilesRootSnapshot[] = [];
        for (const item of rawList) {
          const parsed = parseFilesRootSnapshot(item);
          if (parsed) valid.push(parsed);
        }
        valid.sort(compareByAccessedAt);
        return valid;
      });
    },

    async delete(rootKey): Promise<void> {
      await withDatabase(async (db) => {
        const tx = db.transaction(FILES_SNAPSHOT_IDB_STORE, "readwrite");
        const done = transactionDone(tx);
        tx.objectStore(FILES_SNAPSHOT_IDB_STORE).delete(rootKey);
        await done;
      });
    },

    async clearEnvironment(environmentId): Promise<void> {
      await withDatabase(async (db) => {
        const tx = db.transaction(FILES_SNAPSHOT_IDB_STORE, "readwrite");
        const store = tx.objectStore(FILES_SNAPSHOT_IDB_STORE);
        const done = transactionDone(tx);
        const keys = await requestToPromise(
          store.index(ENVIRONMENT_INDEX).getAllKeys(keyQuery(environmentId)),
        );
        for (const key of keys) {
          store.delete(key);
        }
        await done;
      });
    },

    async clearAll(): Promise<void> {
      await withDatabase(async (db) => {
        const tx = db.transaction(FILES_SNAPSHOT_IDB_STORE, "readwrite");
        const done = transactionDone(tx);
        tx.objectStore(FILES_SNAPSHOT_IDB_STORE).clear();
        await done;
      });
    },
  };
}

let sharedCache: FilesSnapshotCache | undefined;
let overrideCache: FilesSnapshotCache | undefined;
const clearListeners = new Set<(environmentId: string | null) => void>();

/** Shared browser/Desktop `FilesSnapshotCache` backed by IndexedDB `sigo-files-snapshots` v2. */
export function getBrowserFilesSnapshotCache(): FilesSnapshotCache {
  if (overrideCache) return overrideCache;
  sharedCache ??= createIndexedDbFilesSnapshotCache();
  return sharedCache;
}

/** Override the shared browser snapshot cache in unit tests; pass `undefined` to restore default. */
export function setBrowserFilesSnapshotCacheForTests(cache: FilesSnapshotCache | undefined): void {
  overrideCache = cache;
}

/** Subscribe to snapshot clear notifications (`null` means all environments cleared, string means one environmentId). */
export function subscribeFilesSnapshotsCleared(
  listener: (environmentId: string | null) => void,
): () => void {
  clearListeners.add(listener);
  return () => {
    clearListeners.delete(listener);
  };
}

function notifySnapshotsCleared(environmentId: string | null): void {
  for (const listener of clearListeners) {
    listener(environmentId);
  }
}

/** Clear all persisted Files tree snapshots (called on Web/Desktop sign-out and account deletion). */
export async function clearAllFilesSnapshots(): Promise<void> {
  notifySnapshotsCleared(null);
  try {
    await getBrowserFilesSnapshotCache().clearAll();
  } catch {
    // Non-fatal: private browsing or blocked IndexedDB should never block sign-out.
  }
}

/** Clear all persisted Files tree snapshots for a single computer (called on logout or device revocation). */
export async function clearEnvironmentFilesSnapshots(environmentId: string): Promise<void> {
  notifySnapshotsCleared(environmentId);
  try {
    await getBrowserFilesSnapshotCache().clearEnvironment(environmentId);
  } catch {
    // Non-fatal: private browsing or blocked IndexedDB should never block logout or revocation handling.
  }
}
