import type { SyncEvent, SyncRole } from "./protocol.ts";
import { isPlainRecord } from "./sync-collections.ts";
import { partitionsOf, setComplete, storeDelta } from "./sync-session-partition.ts";
import type { SyncSessionRuntime } from "./sync-session-runtime.ts";

// Applies one server sync event to the replica: snapshot assembly, deltas, catch-up, and roster updates.

function pruneSnapshotCollection(runtime: SyncSessionRuntime, name: string): void {
  runtime.collectionsByName
    .get(name)
    ?.pruneSyncedExcept(runtime.snapshotSeenIds?.get(name) ?? new Set<string>());
}

/** Stores and announces the collections that a first view needs. */
function finishPrimarySnapshot(runtime: SyncSessionRuntime): void {
  const persisted: Record<string, readonly Record<string, unknown>[]> = {};
  for (const name of runtime.collectionsByName.keys()) {
    if (runtime.snapshotDeferred.includes(name)) continue;
    pruneSnapshotCollection(runtime, name);
    persisted[name] = runtime.snapshotBuffer?.get(name) ?? [];
  }
  runtime.seq = runtime.snapshotSeq;
  const { storage, role, snapshotSeq: seq, snapshotKey: scopeKey } = runtime;
  if (storage) {
    void runtime.enqueueStorageWrite(async () => {
      await storage.saveSnapshot({ seq, scopeKey, role, collections: persisted });
      broadcastStoredSnapshot(runtime, seq, scopeKey, role);
    });
  }
  runtime.notifySession();
}

function finishDeferredSnapshot(runtime: SyncSessionRuntime): void {
  const known = runtime.snapshotDeferred.filter((name) => runtime.collectionsByName.has(name));
  for (const name of known) pruneSnapshotCollection(runtime, name);
  const { storage, role, snapshotSeq: seq, snapshotKey: scopeKey } = runtime;
  if (storage?.deferred) {
    const { deferred } = storage;
    void runtime.enqueueStorageWrite(async () => {
      await deferred.finish(known);
      broadcastStoredSnapshot(runtime, seq, scopeKey, role);
    });
  }
}

function broadcastStoredSnapshot(
  runtime: SyncSessionRuntime,
  seq: number,
  scopeKey: string,
  role: SyncRole | null,
): void {
  runtime.tabCoordinator?.broadcast({
    type: "snapshot_applied",
    senderId: runtime.tabCoordinator.tabId,
    seq,
    scopeKey,
    role,
  });
}

export function applySyncEvent(runtime: SyncSessionRuntime, event: SyncEvent): void {
  switch (event.type) {
    case "snapshot_start": {
      runtime.snapshotBuffer = new Map();
      runtime.snapshotSeenIds = new Map();
      for (const name of runtime.collectionsByName.keys()) {
        runtime.snapshotBuffer.set(name, []);
        runtime.snapshotSeenIds.set(name, new Set());
      }
      runtime.snapshotDeferred = [];
      runtime.snapshotSeq = event.seq;
      runtime.snapshotKey = event.scopeKey ?? runtime.scopeKey;
      if (event.role !== undefined) runtime.role = event.role;
      runtime.snapshotTotal = event.totalCount;
      runtime.snapshotLoaded = 0;
      runtime.scopeKey = runtime.snapshotKey;
      runtime.options.onProgress?.({ loaded: 0, total: runtime.snapshotTotal });
      return;
    }
    case "snapshot_chunk": {
      if (!runtime.snapshotBuffer || !runtime.snapshotSeenIds) return;
      let seen = runtime.snapshotSeenIds.get(event.collection);
      if (!seen) {
        seen = new Set();
        runtime.snapshotSeenIds.set(event.collection, seen);
      }
      const col = runtime.collectionsByName.get(event.collection);
      for (const id of col?.upsertSyncedBatch(event.items) ?? []) seen.add(id);

      if (runtime.snapshotDeferred.includes(event.collection)) {
        const deferred = runtime.storage?.deferred;
        if (deferred && col) {
          const { collection, items } = event;
          const partitions = partitionsOf(runtime, collection, items);
          void runtime.enqueueStorageWrite(() =>
            deferred.saveChunk({ collection, items, partitions }),
          );
        }
        return;
      }
      let list = runtime.snapshotBuffer.get(event.collection);
      if (!list) {
        list = [];
        runtime.snapshotBuffer.set(event.collection, list);
      }
      for (const item of event.items) if (isPlainRecord(item)) list.push(item);
      runtime.snapshotLoaded += event.items.length;
      runtime.options.onProgress?.({
        loaded: runtime.snapshotLoaded,
        total: runtime.snapshotTotal,
      });
      return;
    }
    case "snapshot_deferred": {
      if (!runtime.snapshotBuffer) return;
      runtime.snapshotDeferred = event.collections;
      finishPrimarySnapshot(runtime);
      // Until the rest has arrived, a new connection has to ask for the whole snapshot again.
      runtime.needsCollectionSnapshot = true;
      void runtime.storageQueue.then(() => {
        runtime.resolveReady();
      });
      return;
    }
    case "snapshot_end": {
      if (!runtime.snapshotBuffer || !runtime.snapshotSeenIds) return;
      if (runtime.snapshotDeferred.length > 0) finishDeferredSnapshot(runtime);
      else finishPrimarySnapshot(runtime);
      runtime.needsCollectionSnapshot = false;
      runtime.snapshotBuffer = null;
      runtime.snapshotSeenIds = null;
      setComplete(runtime);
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
        void storeDelta(runtime, currentSeq, change, () => {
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
      runtime.scopeKey = event.scopeKey ?? runtime.scopeKey;
      if (event.role !== undefined) runtime.role = event.role;
      runtime.reconnectAttempt = 0;
      const { idbStore } = runtime;
      if (idbStore) {
        const key = runtime.scopeKey;
        const nextRole = runtime.role;
        void runtime.enqueueStorageWrite(() =>
          idbStore.saveMetadata({ scopeKey: key, role: nextRole }),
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
    case "metadata_updated": {
      runtime.scopeKey = event.scopeKey;
      runtime.role = event.role;
      const { idbStore } = runtime;
      if (idbStore) {
        const key = runtime.scopeKey;
        const nextRole = runtime.role;
        void runtime.enqueueStorageWrite(() =>
          idbStore.saveMetadata({ scopeKey: key, role: nextRole }),
        );
      }
      runtime.tabCoordinator?.broadcast({
        type: "metadata_updated",
        senderId: runtime.tabCoordinator.tabId,
        scopeKey: runtime.scopeKey,
        role: runtime.role,
      });
      runtime.notifySession();
      return;
    }
  }
}
