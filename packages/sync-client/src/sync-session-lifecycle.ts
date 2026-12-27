import type { OpenSyncSessionOptions, SyncStoragePort } from "./sync-client-types.ts";
import type { SyncCollectionReload } from "./sync-collections.ts";
import type { SyncDeferredStorage } from "./sync-idb-deferred.ts";
import type { SyncPersistedState } from "./sync-idb.ts";
import type { PersistedOutboxEntry } from "./sync-outbox.ts";
import { SyncRowError } from "./sync-row-error.ts";
import { addPartition, setComplete } from "./sync-session-partition.ts";
import { scheduleRemoval } from "./sync-session-removal.ts";
import type { SyncSessionRuntime } from "./sync-session-runtime.ts";
import { SyncUpgradeRequiredError } from "./sync-upgrade.ts";

// Session storage queue, local hydration, revocation, and HTTP probing.

export function enqueueStorageWrite(
  runtime: SyncSessionRuntime,
  task: () => Promise<void>,
): Promise<void> {
  const next = runtime.storageQueue.then(async () => {
    if (runtime.revoked) return;
    try {
      await task();
    } catch (error) {
      if (error instanceof SyncRowError) runtime.reportProtocolError(error, "replica");
      // Non-fatal: storage errors on closing/purged DB must not break the sync loop.
    }
  });
  runtime.storageQueue = next;
  return next;
}

/**
 * Rejects queued changes that another contract version wrote and returns the rest. Replaying one
 * could write a shape the Service reads differently, so it stays archived with its content instead
 * (ADR-0090).
 */
async function rejectOutdatedMutations(
  runtime: SyncSessionRuntime,
): Promise<PersistedOutboxEntry[]> {
  const { contractVersion, outdatedMutation } = runtime.options;
  const entries = await runtime.outboxStore.list();
  if (contractVersion === undefined || !outdatedMutation) return entries;
  const current: PersistedOutboxEntry[] = [];
  for (const entry of entries) {
    if (entry.contractVersion === contractVersion) {
      current.push(entry);
      continue;
    }
    const { mutationId, type, payload } = entry;
    const rejection = { mutationId, type, payload, ...outdatedMutation };
    await runtime.outboxStore.archive(rejection);
    if (!runtime.closed && !runtime.revoked) runtime.emitRejection(rejection);
  }
  return current;
}

/** Lets the page paint and answer before the main thread takes more work. */
function whenIdle(): Promise<void> {
  const requestIdle: unknown = Reflect.get(globalThis, "requestIdleCallback");
  return new Promise((resolve) => {
    if (typeof requestIdle !== "function") setTimeout(resolve, 0);
    else Reflect.apply(requestIdle, globalThis, [() => resolve(), { timeout: 100 }]);
  });
}

/**
 * Lets the page draw and answer between two parts of the work. A browser calls back about 20 times a
 * second when it is idle, so waiting for that would make 100 parts last for seconds.
 */
function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/** Loads the collections that the first view did not wait for, while the session already syncs. */
async function hydrateDeferred(
  runtime: SyncSessionRuntime,
  storage: SyncDeferredStorage,
): Promise<void> {
  const { deferredReloads: reloads } = runtime;
  let invalid: SyncRowError | undefined;
  try {
    await whenIdle();
    for await (const { collection, items } of storage.read()) {
      await nextTask();
      await runtime.urgentRead;
      if (runtime.closed || runtime.revoked) return;
      const problem = reloads.get(collection)?.add(items);
      invalid ??= problem;
    }
    for (const reload of reloads.values()) reload.finish();
    scheduleRemoval(runtime);
    // A later load replaces this one and speaks for the rows then.
    if (!invalid && !runtime.needsCollectionSnapshot && runtime.deferredReloads === reloads)
      setComplete(runtime);
  } catch (error) {
    // Reading fails on a closing database too, which needs nothing.
    if (!(error instanceof SyncRowError)) return;
    invalid = error;
  }
  if (!invalid || runtime.closed || runtime.revoked) return;
  runtime.reportProtocolError(invalid, "replica");
  // The Service has every row: ask for the whole snapshot, on a new connection if one is open.
  runtime.needsCollectionSnapshot = true;
  runtime.activeSocket?.close(1000, "replica_incomplete");
}

/** Reads what the first page shows, so that it comes in one frame with the rows of the first view. */
async function readFirstPartition(
  { deferred }: SyncStoragePort,
  { startAt }: OpenSyncSessionOptions,
  { collections, deferredCollections = [] }: SyncPersistedState,
) {
  const first = deferredCollections.length > 0 ? startAt?.(collections) : undefined;
  const names = first?.collections.map(({ name }) => name) ?? [];
  if (!deferred || !first || !names.every((name) => deferredCollections.includes(name))) return;
  try {
    return {
      partition: first.partition,
      rows: await deferred.readPartition(first.partition, names),
    };
  } catch {
    // The background load reads the same records and reports what is wrong with them.
    return undefined;
  }
}

/** Starts a load of the stored rows of deferred collections. The previous one ends. */
function beginDeferredReloads(runtime: SyncSessionRuntime, names: readonly string[]): void {
  const reloads = new Map<string, SyncCollectionReload>();
  for (const name of names) {
    const reload = runtime.collectionsByName.get(name)?.beginReload();
    if (reload) reloads.set(name, reload);
  }
  runtime.deferredReloads = reloads;
  runtime.knownPartitions.clear();
}

export async function hydrateFromStorage(
  runtime: SyncSessionRuntime,
  opening = false,
): Promise<void> {
  const { storage, options } = runtime;
  let deferred: readonly string[] = [];
  let hasReplica = false;
  if (storage) {
    try {
      const cached = await storage.loadInitialState();
      // Later on a change from another tab could arrive during this wait and be lost.
      const first =
        cached && opening ? await readFirstPartition(storage, options, cached) : undefined;
      if (cached && !runtime.closed && !runtime.revoked) {
        const invalidRows = [...(cached.invalidRows ?? [])];
        hasReplica = true;
        runtime.seq = cached.seq;
        if (storage.deferred) deferred = cached.deferredCollections ?? [];
        const cachedNames = new Set(cached.snapshotCollections ?? Object.keys(cached.collections));
        runtime.needsCollectionSnapshot = options.collections.some(
          ({ name }) => !cachedNames.has(name),
        );
        runtime.scopeKey = cached.scopeKey;
        if (cached.role !== undefined) runtime.role = cached.role;
        runtime.batchCollectionChanges(() => {
          for (const [name, col] of runtime.collectionsByName) {
            const items = cached.collections[name];
            if (!items) continue;
            const invalid = col.replaceAllSynced(items);
            if (invalid) invalidRows.push(invalid);
          }
          beginDeferredReloads(runtime, deferred);
          if (first) addPartition(runtime, first.partition, first.rows);
        });
        // The valid rows stay readable while a full snapshot replaces the damaged replica.
        if (invalidRows.length > 0) runtime.needsCollectionSnapshot = true;
        for (const invalid of invalidRows) runtime.reportProtocolError(invalid, "replica");
      }
    } catch {
      // Non-fatal: corrupted or unavailable IndexedDB falls back to server snapshot.
    }
  }
  if (!options.outbox && !runtime.closed && !runtime.revoked) {
    try {
      const pendingEntries = await rejectOutdatedMutations(runtime);
      if (!runtime.closed && !runtime.revoked) {
        for (const entry of pendingEntries) {
          runtime.applyOptimisticOps(entry.mutationId, entry.optimistic);
        }
        runtime.setPendingCount(pendingEntries.length);
      }
    } catch {
      // Non-fatal: outbox restore errors will recover on next sync.
    }
  }
  if (hasReplica && deferred.length === 0) {
    scheduleRemoval(runtime);
    if (!runtime.needsCollectionSnapshot) setComplete(runtime);
  }
  runtime.notifySession();
  runtime.resolveLocalReady();
  if (storage?.deferred && deferred.length > 0 && !runtime.closed && !runtime.revoked) {
    void hydrateDeferred(runtime, storage.deferred);
  }
}

export async function handleRevoked(
  runtime: SyncSessionRuntime,
  reason: string,
  fromPeerTab = false,
): Promise<void> {
  if (runtime.revoked || runtime.closed) return;
  runtime.revoked = true;
  runtime.clearTimers();
  if (runtime.activeSocket) {
    try {
      runtime.activeSocket.close(1000, "revoked");
    } catch {
      // Ignore close errors on already-closing socket.
    }
    runtime.activeSocket = null;
    runtime.activeRpcClient = null;
  }

  for (const col of runtime.collectionsByName.values()) col.clearAll();
  runtime.setPendingCount(0);

  const revokeError = new Error(reason || "access_revoked");
  for (const [, waiter] of runtime.mutationWaiters) {
    waiter.reject(revokeError);
  }
  runtime.mutationWaiters.clear();

  if (!fromPeerTab) {
    runtime.tabCoordinator?.broadcast({
      type: "access_revoked",
      senderId: runtime.tabCoordinator.tabId,
      reason: reason || "access_revoked",
    });
    await runtime.tabCoordinator?.dispose();
    runtime.tabCoordinator = null;
    // Wait for any in-flight storage write before wiping so it cannot re-open IndexedDB after delete.
    await runtime.storageQueue.catch(() => undefined);
    await runtime.outboxStore.clear().catch(() => undefined);
    if (runtime.storage) {
      await runtime.storage.clear().catch(() => undefined);
    }
  } else {
    await runtime.tabCoordinator?.dispose();
    runtime.tabCoordinator = null;
    runtime.idbStore?.close();
  }

  runtime.setStatus("revoked");
  runtime.options.onAccessRevoked?.(reason || "access_revoked");
  runtime.rejectReady(revokeError);
}

/** Probes access after a failed connection, leaving transient failures eligible for reconnect. */
export async function probeAccessRevocation(runtime: SyncSessionRuntime): Promise<boolean> {
  if (runtime.closed || runtime.revoked) return false;
  try {
    const reason = await runtime.options.transport.probeRevocation?.(runtime.seq);
    if (reason === undefined) return false;
    await runtime.handleRevoked(reason);
    return true;
  } catch (error) {
    if (error instanceof SyncUpgradeRequiredError) {
      runtime.requireUpgrade(error);
      return true;
    }
    // Offline and other transient probe failures are retried by reconnect.
    return false;
  }
}
