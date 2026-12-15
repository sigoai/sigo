import { ORPCError } from "@orpc/client";

import {
  WORKSPACE_REPLICA_SCHEMA_VERSION,
  upgradeWorkspaceOutboxMutation,
  upgradeCachedWorkspaceRow,
} from "../contract/replica-upgrade.ts";
import { createWorkspaceHttpClient } from "./workspace-http-client.ts";
import type { SyncRpcClient } from "./workspace-sync-client-types.ts";
import type { SyncSessionRuntime } from "./workspace-sync-session-runtime.ts";

// Session storage queue, local hydration, revocation, and HTTP probing.

export function enqueueStorageWrite(
  runtime: SyncSessionRuntime,
  task: () => Promise<void>,
): Promise<void> {
  const next = runtime.storageQueue.then(async () => {
    if (runtime.revoked) return;
    try {
      await task();
    } catch {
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
        runtime.seq = cached.seq;
        const cachedNames = new Set(cached.snapshotCollections ?? Object.keys(cached.collections));
        const legacyReplica =
          runtime.idbStore !== null && cached.replicaVersion !== WORKSPACE_REPLICA_SCHEMA_VERSION;
        runtime.needsCollectionSnapshot =
          legacyReplica || options.collections.some(({ name }) => !cachedNames.has(name));
        runtime.workspaceKey = cached.workspaceKey;
        if (cached.role !== undefined) runtime.role = cached.role;
        for (const [name, col] of runtime.collectionsByName) {
          const items = cached.collections[name];
          if (items)
            col.replaceAllSynced(
              legacyReplica ? items.map((item) => upgradeCachedWorkspaceRow(name, item)) : items,
            );
        }
      }
    } catch {
      // Non-fatal: corrupted or unavailable IndexedDB falls back to server snapshot.
    }
  }
  if (!options.outbox && !runtime.closed && !runtime.revoked) {
    try {
      const pendingEntries = await runtime.outboxStore.list();
      for (const entry of pendingEntries) {
        const upgraded = upgradeWorkspaceOutboxMutation(entry);
        // An old parent patch has no provisional sort key. The upgraded write still replays.
        if (upgraded && upgraded.type === entry.type) {
          runtime.applyOptimisticOps(
            entry.mutationId,
            entry.optimistic.map((op) =>
              op.op === "upsert"
                ? {
                    op: "upsert",
                    collection: op.collection,
                    item: upgradeCachedWorkspaceRow(op.collection, op.item),
                  }
                : op,
            ),
          );
        }
      }
      runtime.setPendingCount(pendingEntries.length);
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

export function createHttpRpcClient(runtime: SyncSessionRuntime): SyncRpcClient {
  return createWorkspaceHttpClient({
    serviceOrigin: runtime.serviceOrigin,
    workspaceId: runtime.workspaceId,
    getToken: runtime.getToken,
    fetch: runtime.options.fetch,
  });
}

/**
 * Probes the HTTP sync endpoint after a failed WebSocket upgrade to distinguish
 * "offline / transient transport failure" from "HTTP 404 member removed / Workspace deleted".
 */
export async function probeAccessRevocation(runtime: SyncSessionRuntime): Promise<boolean> {
  if (runtime.closed || runtime.revoked) return false;
  if (!runtime.options.fetch && typeof globalThis.fetch === "undefined") return false;
  try {
    const httpClient = runtime.createHttpRpcClient();
    await httpClient.pull({ sinceSeq: runtime.seq });
    return false;
  } catch (error) {
    if (error instanceof ORPCError && error.code === "NOT_FOUND") {
      await runtime.handleRevoked("member_removed");
      return true;
    }
    return false;
  }
}
