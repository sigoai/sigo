import { z } from "zod";

import type { SyncEvent } from "./protocol.ts";
import { isPlainRecord } from "./sync-collections.ts";
import { SyncRowError } from "./sync-row-error.ts";
import {
  finishPartitions,
  partitionedNames,
  storeChunk,
  storeDelta,
  storeSnapshot,
} from "./sync-session-partition.ts";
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
  for (const [name, { entry }] of runtime.collectionsByName) {
    if (entry.partitionOf || runtime.snapshotDeferred.includes(name)) continue;
    pruneSnapshotCollection(runtime, name);
    persisted[name] = runtime.snapshotBuffer?.get(name) ?? [];
  }
  runtime.seq = runtime.snapshotSeq;
  storeSnapshot(runtime, persisted, storedSnapshotAnnouncer(runtime));
  runtime.notifySession();
}

/** Tells the other tabs that this snapshot is in the storage they share. */
function storedSnapshotAnnouncer(runtime: SyncSessionRuntime): () => void {
  const { role, snapshotSeq: seq, snapshotKey: scopeKey } = runtime;
  return () =>
    runtime.tabCoordinator?.broadcast({
      type: "snapshot_applied",
      senderId: runtime.tabCoordinator.tabId,
      seq,
      scopeKey,
      role,
    });
}

/** A collection with partitions that arrives like any other would be lost: nothing holds all of it. */
function requireDeferred(runtime: SyncSessionRuntime): void {
  const missing = partitionedNames(runtime).find(
    (name) => !runtime.snapshotDeferred.includes(name),
  );
  if (missing === undefined) return;
  const message = "A collection with partitions has to be deferred.";
  throw new SyncRowError(
    missing,
    null,
    new z.ZodError([{ code: "custom", path: [], message, input: missing }]),
  );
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
      const col = runtime.collectionsByName.get(event.collection);
      if (col?.entry.partitionOf) {
        storeChunk(runtime, col, event.items);
        return;
      }
      let seen = runtime.snapshotSeenIds.get(event.collection);
      if (!seen) {
        seen = new Set();
        runtime.snapshotSeenIds.set(event.collection, seen);
      }
      for (const { id } of col?.upsertSyncedBatch(event.items) ?? []) seen.add(id);
      // Without partitions it is not stored: every session loads it from the Service.
      if (runtime.snapshotDeferred.includes(event.collection)) return;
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
      requireDeferred(runtime);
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
      requireDeferred(runtime);
      if (runtime.snapshotDeferred.length === 0) finishPrimarySnapshot(runtime);
      for (const name of runtime.snapshotDeferred)
        if (!runtime.collectionsByName.get(name)?.entry.partitionOf)
          pruneSnapshotCollection(runtime, name);
      if (partitionedNames(runtime).length > 0)
        finishPartitions(runtime, storedSnapshotAnnouncer(runtime));
      runtime.needsCollectionSnapshot = false;
      runtime.snapshotBuffer = null;
      runtime.snapshotSeenIds = null;
      runtime.notifySession();
      return;
    }
    case "delta": {
      const col = runtime.collectionsByName.get(event.change.collection);
      if (col) col.applySyncedChange(event.change);
      if (event.change.seq > runtime.seq) runtime.seq = event.change.seq;
      const currentSeq = runtime.seq;
      const { change } = event;
      void storeDelta(runtime, currentSeq, change, () => {
        runtime.tabCoordinator?.broadcast({
          type: "delta_applied",
          senderId: runtime.tabCoordinator.tabId,
          seq: currentSeq,
          change,
        });
      });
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
