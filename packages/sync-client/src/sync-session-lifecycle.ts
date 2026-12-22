import { SyncRowError } from "./sync-row-error.ts";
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

export async function hydrateFromStorage(runtime: SyncSessionRuntime): Promise<void> {
  const { storage, options } = runtime;
  if (storage) {
    try {
      const cached = await storage.loadInitialState();
      if (cached && !runtime.closed && !runtime.revoked) {
        const invalidRows = [...(cached.invalidRows ?? [])];
        runtime.seq = cached.seq;
        const cachedNames = new Set(cached.snapshotCollections ?? Object.keys(cached.collections));
        const upgrade = options.upgradeReplica;
        const legacyReplica =
          runtime.idbStore !== null && upgrade && cached.replicaVersion !== upgrade.version;
        runtime.needsCollectionSnapshot =
          Boolean(legacyReplica) || options.collections.some(({ name }) => !cachedNames.has(name));
        runtime.scopeKey = cached.scopeKey;
        if (cached.role !== undefined) runtime.role = cached.role;
        for (const [name, col] of runtime.collectionsByName) {
          const items = cached.collections[name];
          if (!items) continue;
          const invalid = col.replaceAllSynced(
            legacyReplica ? items.map((item) => upgrade.upgradeRow(name, item)) : items,
          );
          if (invalid) invalidRows.push(invalid);
        }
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
      const pendingEntries = await runtime.outboxStore.list();
      if (!runtime.closed && !runtime.revoked) {
        for (const entry of pendingEntries) {
          const upgrade = options.upgradeReplica;
          const upgraded = upgrade ? upgrade.upgradeMutation(entry) : entry;
          // An old parent patch has no provisional Sub-task order key. The upgraded write still replays.
          if (upgraded && upgraded.type === entry.type) {
            runtime.applyOptimisticOps(
              entry.mutationId,
              entry.optimistic.map((op) =>
                op.op === "upsert" && upgrade
                  ? {
                      op: "upsert",
                      collection: op.collection,
                      item: upgrade.upgradeRow(op.collection, op.item),
                    }
                  : op.op === "patch" && upgrade
                    ? {
                        op: "patch",
                        collection: op.collection,
                        id: op.id,
                        patch: upgrade.upgradePatch(op.collection, op.patch),
                        when: op.when,
                      }
                    : op,
              ),
            );
          }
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
