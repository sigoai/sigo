import { SyncMutationRejectedError } from "./sync-outbox.ts";
import type { SyncSessionRuntime } from "./sync-session-runtime.ts";
import { SyncUpgradeRequiredError } from "./sync-upgrade.ts";
import type { TabSyncMessage } from "./tab-coordinator.ts";

// Applies BroadcastChannel messages from the leader tab to follower tabs.

export function handleTabMessage(runtime: SyncSessionRuntime, message: TabSyncMessage): void {
  if (runtime.closed || runtime.revoked) return;
  switch (message.type) {
    case "hello": {
      if (runtime.leader && runtime.tabCoordinator) {
        runtime.tabCoordinator.broadcast({
          type: "leader_state",
          senderId: runtime.tabCoordinator.tabId,
          status: runtime.status,
          seq: runtime.seq,
          scopeKey: runtime.scopeKey,
          role: runtime.role,
          pendingCount: runtime.pendingCount,
        });
      }
      return;
    }
    case "leader_state": {
      if (runtime.leader) return;
      // A leader can already be ahead of its storage queue. Only applied rows advance our cursor.
      if (message.scopeKey) runtime.scopeKey = message.scopeKey;
      if (message.role !== null) runtime.role = message.role;
      runtime.setPendingCount(message.pendingCount);
      if (message.status === "upgrade-required") {
        runtime.requireUpgrade(new SyncUpgradeRequiredError());
        return;
      }
      runtime.setStatus(message.status);
      // This tab shows what the device has, as the leader does, instead of loading on.
      if (message.status === "service-behind") runtime.rejectReady(new SyncUpgradeRequiredError());
      if (message.status === "synced") {
        void runtime.hydrateFromStorage().then(() => {
          runtime.resolveReady();
        });
      }
      return;
    }
    case "outbox_enqueued": {
      runtime.applyOptimisticOps(message.mutationId, message.optimistic);
      runtime.setPendingCount(message.pendingCount);
      runtime.notifySession();
      if (runtime.leader) {
        void runtime.drainOutbox();
      }
      return;
    }
    case "outbox_settled": {
      const { ack } = message;
      runtime.applyMutationAck(
        message.mutationId,
        ack.deduplicated && ack.seq <= runtime.seq ? [] : ack.changes,
      );
      if (message.ack.seq > runtime.seq) runtime.seq = message.ack.seq;
      runtime.setPendingCount(message.pendingCount);
      const waiter = runtime.mutationWaiters.get(message.mutationId);
      if (waiter) {
        runtime.mutationWaiters.delete(message.mutationId);
        waiter.resolve(message.ack);
      }
      runtime.notifySession();
      if (message.mutationType) {
        runtime.notifyMutationAcknowledged(message.mutationType, ack);
      }
      return;
    }
    case "outbox_rejected": {
      runtime.clearOptimisticEverywhere(message.rejection.mutationId);
      runtime.setPendingCount(message.pendingCount);
      runtime.emitRejection(message.rejection);
      const waiter = runtime.mutationWaiters.get(message.rejection.mutationId);
      if (waiter) {
        runtime.mutationWaiters.delete(message.rejection.mutationId);
        waiter.reject(new SyncMutationRejectedError(message.rejection));
      }
      runtime.notifySession();
      return;
    }
    case "delta_applied": {
      if (runtime.leader) return;
      const col = runtime.collectionsByName.get(message.change.collection);
      if (col) col.applySyncedChange(message.change);
      if (message.seq > runtime.seq) runtime.seq = message.seq;
      runtime.notifySession();
      return;
    }
    case "snapshot_applied": {
      if (runtime.leader) return;
      runtime.scopeKey = message.scopeKey;
      if (message.role !== null) runtime.role = message.role;
      void runtime.hydrateFromStorage().then(() => {
        runtime.resolveReady();
        runtime.notifySession();
      });
      return;
    }
    case "metadata_updated": {
      runtime.scopeKey = message.scopeKey;
      runtime.role = message.role;
      runtime.notifySession();
      return;
    }
    case "access_revoked": {
      void runtime.handleRevoked(message.reason, true);
      return;
    }
    case "leader_released": {
      return;
    }
  }
}
