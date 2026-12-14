import type { WorkspaceSyncEvent } from "../sync-contract.ts";
import { isPlainRecord } from "./workspace-sync-collections.ts";
import type { SyncSessionRuntime } from "./workspace-sync-session-runtime.ts";

// Applies one server sync event to the replica: snapshot assembly, deltas, catch-up, and roster updates.

export function applySyncEvent(runtime: SyncSessionRuntime, event: WorkspaceSyncEvent): void {
  switch (event.type) {
    case "snapshot_start": {
      runtime.snapshotBuffer = new Map();
      runtime.snapshotSeenIds = new Map();
      for (const name of runtime.collectionsByName.keys()) {
        runtime.snapshotBuffer.set(name, []);
        runtime.snapshotSeenIds.set(name, new Set());
      }
      runtime.snapshotSeq = event.seq;
      runtime.snapshotKey = event.workspaceKey;
      runtime.snapshotTotal = event.totalCount;
      runtime.snapshotLoaded = 0;
      runtime.workspaceKey = event.workspaceKey;
      runtime.options.onProgress?.({ loaded: 0, total: runtime.snapshotTotal });
      return;
    }
    case "snapshot_chunk": {
      if (!runtime.snapshotBuffer || !runtime.snapshotSeenIds) return;
      let list = runtime.snapshotBuffer.get(event.collection);
      if (!list) {
        list = [];
        runtime.snapshotBuffer.set(event.collection, list);
      }
      let seen = runtime.snapshotSeenIds.get(event.collection);
      if (!seen) {
        seen = new Set();
        runtime.snapshotSeenIds.set(event.collection, seen);
      }
      const chunkRecords: Record<string, unknown>[] = [];
      for (let i = 0; i < event.items.length; i += 1) {
        const item = event.items[i];
        if (isPlainRecord(item)) {
          list.push(item);
          chunkRecords.push(item);
        }
      }
      // Apply streamed chunks incrementally so open entities appear before closed entities finish!
      const col = runtime.collectionsByName.get(event.collection);
      if (col && chunkRecords.length > 0) {
        const ids = col.upsertSyncedBatch(chunkRecords);
        for (const id of ids) seen.add(id);
      }
      runtime.snapshotLoaded += event.items.length;
      runtime.options.onProgress?.({
        loaded: runtime.snapshotLoaded,
        total: runtime.snapshotTotal,
        ...(event.phase !== undefined && { phase: event.phase }),
      });
      return;
    }
    case "snapshot_end": {
      if (!runtime.snapshotBuffer || !runtime.snapshotSeenIds) return;
      const persisted: Record<string, readonly Record<string, unknown>[]> = {};
      for (const [name, col] of runtime.collectionsByName) {
        const seen = runtime.snapshotSeenIds.get(name) ?? new Set<string>();
        col.pruneSyncedExcept(seen);
        persisted[name] = runtime.snapshotBuffer.get(name) ?? [];
      }
      runtime.seq = event.seq;
      runtime.needsCollectionSnapshot = false;
      const finishedSeq = runtime.snapshotSeq;
      const finishedKey = runtime.snapshotKey;
      runtime.snapshotBuffer = null;
      runtime.snapshotSeenIds = null;
      const { storage, role } = runtime;
      if (storage) {
        void runtime.enqueueStorageWrite(async () => {
          await storage.saveSnapshot({
            seq: finishedSeq,
            workspaceKey: finishedKey,
            role,
            collections: persisted,
          });
          runtime.tabCoordinator?.broadcast({
            type: "snapshot_applied",
            senderId: runtime.tabCoordinator.tabId,
            seq: finishedSeq,
            workspaceKey: finishedKey,
            role,
          });
        });
      }
      runtime.notifySession();
      return;
    }
    case "delta": {
      const col = runtime.collectionsByName.get(event.change.collection);
      if (col) col.applySyncedChange(event.change);
      if (event.change.seq > runtime.seq) runtime.seq = event.change.seq;
      const currentSeq = runtime.seq;
      const { storage, change } = { storage: runtime.storage, change: event.change };
      if (storage) {
        void runtime.enqueueStorageWrite(async () => {
          await storage.saveDelta({ seq: currentSeq, change });
          runtime.tabCoordinator?.broadcast({
            type: "delta_applied",
            senderId: runtime.tabCoordinator.tabId,
            seq: currentSeq,
            change,
          });
        });
      }
      runtime.notifySession();
      return;
    }
    case "caught_up": {
      runtime.seq = Math.max(runtime.seq, event.seq);
      runtime.workspaceKey = event.workspaceKey;
      runtime.role = event.role;
      runtime.reconnectAttempt = 0;
      const { idbStore } = runtime;
      if (idbStore) {
        const key = runtime.workspaceKey;
        const nextRole = runtime.role;
        void runtime.enqueueStorageWrite(() =>
          idbStore.saveMetadata({ workspaceKey: key, role: nextRole }),
        );
      }
      runtime.setStatus("synced");
      void runtime.storageQueue.then(() => {
        runtime.resolveReady();
      });
      void runtime.outboxStore
        .resetRetryDelays()
        .then(() => runtime.drainOutbox())
        .catch(() => undefined);
      return;
    }
    case "roster_updated": {
      runtime.workspaceKey = event.workspaceKey;
      runtime.role = event.role;
      const { idbStore } = runtime;
      if (idbStore) {
        const key = runtime.workspaceKey;
        const nextRole = runtime.role;
        void runtime.enqueueStorageWrite(() =>
          idbStore.saveMetadata({ workspaceKey: key, role: nextRole }),
        );
      }
      runtime.tabCoordinator?.broadcast({
        type: "roster_updated",
        senderId: runtime.tabCoordinator.tabId,
        workspaceKey: runtime.workspaceKey,
        role: runtime.role,
      });
      runtime.notifySession();
      return;
    }
  }
}
