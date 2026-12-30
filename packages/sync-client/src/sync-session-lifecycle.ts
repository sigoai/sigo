import type { PersistedOutboxEntry } from "./sync-outbox.ts";
import { SyncRowError } from "./sync-row-error.ts";
import {
  adoptPartitions,
  holdPartition,
  releasePartitions,
  reloadPartitions,
} from "./sync-session-partition.ts";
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

export async function hydrateFromStorage(
  runtime: SyncSessionRuntime,
  opening = false,
): Promise<void> {
  const { storage, options } = runtime;
  if (storage) {
    try {
      const cached = await storage.loadInitialState();
      if (cached && !runtime.closed && !runtime.revoked) {
        const invalidRows = [...(cached.invalidRows ?? [])];
        runtime.seq = cached.seq;
        const cachedNames = new Set(cached.snapshotCollections ?? Object.keys(cached.collections));
        // What this session could not store is only with the Service.
        const lostStorage = storage.partitions !== undefined && runtime.memoryPartitions !== null;
        runtime.needsCollectionSnapshot =
          lostStorage || options.collections.some(({ name }) => !cachedNames.has(name));
        adoptPartitions(runtime, cached.collections);
        reloadPartitions(runtime);
        // Before the other rows, which show the page: it has all of them in its first frame.
        const first = opening ? options.startAt?.(cached.collections) : undefined;
        if (first !== undefined) await holdPartition(runtime, first);
        if (runtime.closed || runtime.revoked) {
          runtime.resolveLocalReady();
          return;
        }
        runtime.scopeKey = cached.scopeKey;
        if (cached.role !== undefined) runtime.role = cached.role;
        runtime.batchCollectionChanges(() => {
          for (const [name, col] of runtime.collectionsByName) {
            const items = cached.collections[name];
            if (!items || col.entry.partitionOf) continue;
            const invalid = col.replaceAllSynced(items);
            if (invalid) invalidRows.push(invalid);
          }
        });
        scheduleRemoval(runtime);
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
  runtime.notifySession();
  runtime.resolveLocalReady();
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

  releasePartitions(runtime);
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

/** Probes access after a failed connection. False leaves the failure eligible for reconnect. */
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
      return runtime.halt !== null;
    }
    // Offline and other transient probe failures are retried by reconnect.
    return false;
  }
}
