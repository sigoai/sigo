import { createCollection } from "@tanstack/db";

import type { SyncChangeRecord } from "./protocol.ts";
import {
  stripVirtualProps,
  type FinishPartitionRead,
  type InternalCollectionState,
  type InternalOptimisticOp,
  type SyncWriter,
  type SyncCollectionEntry,
  type SyncParsedRow,
} from "./sync-collections.ts";
import { applyFieldPatch, matchesPatchConditions } from "./sync-patch.ts";
import { readRowId, SyncRowError } from "./sync-row-error.ts";
import { applySetEdit } from "./sync-set-edit.ts";

// Internal per-collection synced rows, optimistic overlay, and TanStack DB mirror.

export function createInternalCollection(
  scopeId: string,
  entry: SyncCollectionEntry,
  notifyCollection: (notify: () => void) => void,
  isPartitionHeld: (partition: string) => boolean,
): InternalCollectionState {
  const syncedRows = new Map<string, Record<string, unknown>>();
  const effectiveRows = new Map<string, Record<string, unknown>>();
  const renderedKeys = new Set<string>();
  const optimisticOrder: string[] = [];
  const optimisticByMutation = new Map<string, InternalOptimisticOp[]>();
  const listeners = new Set<() => void>();

  let writer: SyncWriter<Record<string, unknown>> | null = null;
  let readyFlag = true;
  let cachedList: readonly Record<string, unknown>[] | null = null;
  let cancelBulkMirror: (() => void) | null = null;
  /** For each partition that is being read, the ids that changed since the read began. */
  const partitionReads = new Map<string, Set<string>>();

  const belongsTo = (item: Record<string, unknown>, partition: string) =>
    entry.partitionOf?.(item) === partition;

  /** Keeps a row of the Service in memory, unless its partition is closed. */
  function holdSynced({ id, item }: SyncParsedRow): boolean {
    if (entry.partitionOf && !isPartitionHeld(entry.partitionOf(item))) return false;
    syncedRows.set(id, item);
    for (const changed of partitionReads.values()) changed.add(id);
    return true;
  }

  function cancelPendingBulkMirror(): void {
    cancelBulkMirror?.();
    cancelBulkMirror = null;
  }

  function scheduleBulkMirror(): void {
    const requestIdle: unknown = Reflect.get(globalThis, "requestIdleCallback");
    const cancelIdle: unknown = Reflect.get(globalThis, "cancelIdleCallback");
    if (typeof requestIdle === "function" && typeof cancelIdle === "function") {
      const id: unknown = Reflect.apply(requestIdle, globalThis, [
        flushTanStackSnapshot,
        { timeout: 100 },
      ]);
      cancelBulkMirror = () => {
        Reflect.apply(cancelIdle, globalThis, [id]);
      };
    } else {
      const timer = setTimeout(flushTanStackSnapshot, 0);
      cancelBulkMirror = () => clearTimeout(timer);
    }
  }

  function flushTanStackSnapshot(): void {
    cancelBulkMirror = null;
    if (!writer) return;
    writer.begin({ snapshot: true });
    renderedKeys.clear();
    for (const [id, item] of effectiveRows) {
      writer.write({ type: "insert", value: item });
      renderedKeys.add(id);
    }
    writer.commit();
    writer.markReady();
    readyFlag = true;
  }

  function invalidateCachedList(): void {
    cachedList = null;
  }

  function getCachedList(): readonly Record<string, unknown>[] {
    if (cachedList === null) {
      cachedList = [...effectiveRows.values()];
    }
    return cachedList;
  }

  // Direct replica readers only need the maps. Create the TanStack mirror when a caller
  // explicitly asks for it, and seed it with the state already available to those readers.
  let tanstack: ReturnType<typeof createTanStackMirror> | undefined;
  function createTanStackMirror() {
    return createCollection<Record<string, unknown>, string>({
      id: `sync:${scopeId}:${entry.name}`,
      getKey: (item) => {
        const knownKey = entry.readKey?.(item);
        if (knownKey !== undefined) {
          return knownKey;
        }
        const parsed = entry.parseEntry(stripVirtualProps(item));
        if (!parsed.ok) {
          throw new Error(`Invalid row in collection "${entry.name}".`);
        }
        return parsed.id;
      },
      gcTime: 0,
      startSync: true,
      sync: {
        sync: ({ begin, write, commit, markReady }) => {
          writer = {
            begin,
            write: (message) => write(message),
            commit: () => {
              void commit();
            },
            markReady,
          };
          if (effectiveRows.size > 0) flushTanStackSnapshot();
          else markReady();
        },
      },
    });
  }

  function notifyListeners(): void {
    for (const listener of listeners) listener();
  }

  function notify(): void {
    notifyCollection(notifyListeners);
  }

  function computeEffective(id: string): Record<string, unknown> | undefined {
    let current = syncedRows.get(id);
    if (optimisticOrder.length === 0) return current;
    for (const mutationId of optimisticOrder) {
      const ops = optimisticByMutation.get(mutationId);
      if (!ops) continue;
      for (const op of ops) {
        if (op.id !== id) continue;
        switch (op.op) {
          case "upsert":
            current = op.item;
            break;
          case "delete":
            current = undefined;
            break;
          case "patch":
          case "set": {
            if (!current) break;
            if (op.op === "patch" && op.when && !matchesPatchConditions(current, op.when)) {
              break;
            }
            const next =
              op.op === "patch" ? applyFieldPatch(current, op.patch) : applySetEdit(current, op);
            const parsed = entry.parseEntry(next);
            if (parsed.ok && parsed.id === id) {
              current = parsed.item;
            }
            break;
          }
        }
      }
    }
    return current;
  }

  function recomputeKeys(ids: Iterable<string>): void {
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length === 0) return;

    const mirrorDeferred = cancelBulkMirror !== null;
    if (writer && !mirrorDeferred) writer.begin();
    for (const id of uniqueIds) {
      const next = computeEffective(id);
      const existed = renderedKeys.has(id);
      if (next !== undefined) {
        effectiveRows.set(id, next);
        if (writer && !mirrorDeferred) {
          writer.write({ type: existed ? "update" : "insert", value: next });
        }
        if (writer) renderedKeys.add(id);
      } else {
        effectiveRows.delete(id);
        if (existed) {
          if (writer && !mirrorDeferred) writer.write({ type: "delete", key: id });
          renderedKeys.delete(id);
        }
      }
    }
    if (writer && !mirrorDeferred) writer.commit();
    invalidateCachedList();
    notify();
  }

  function replaceAllSynced(items: readonly Record<string, unknown>[]): SyncRowError | undefined {
    cancelPendingBulkMirror();
    syncedRows.clear();
    let firstInvalid: SyncRowError | undefined;
    for (let i = 0; i < items.length; i += 1) {
      const raw = items[i];
      const parsed = entry.parseEntry(raw);
      if (!parsed.ok) {
        firstInvalid ??= new SyncRowError(entry.name, readRowId(raw), parsed.error);
        continue;
      }
      syncedRows.set(parsed.id, parsed.item);
    }

    effectiveRows.clear();
    const hasOptimistic = optimisticOrder.length > 0;
    if (!hasOptimistic) {
      for (const [id, item] of syncedRows) {
        effectiveRows.set(id, item);
      }
    } else {
      const allKeys = new Set<string>(syncedRows.keys());
      for (const mutationId of optimisticOrder) {
        for (const op of optimisticByMutation.get(mutationId) ?? []) {
          allKeys.add(op.id);
        }
      }
      for (const id of allKeys) {
        const next = computeEffective(id);
        if (next !== undefined) effectiveRows.set(id, next);
      }
    }

    // The UI reads the replica directly. Copy large snapshots into TanStack DB during
    // idle time so its work does not compete with paint, with a timeout for busy tabs.
    if (writer && effectiveRows.size > 500) {
      renderedKeys.clear();
      for (const id of effectiveRows.keys()) {
        renderedKeys.add(id);
      }
      readyFlag = true;
      invalidateCachedList();
      scheduleBulkMirror();
      notify();
      return firstInvalid;
    }

    if (writer) {
      flushTanStackSnapshot();
    }
    invalidateCachedList();
    notify();
    return firstInvalid;
  }

  function upsertSyncedBatch(items: readonly unknown[]): readonly SyncParsedRow[] {
    const rows: SyncParsedRow[] = [];
    const touchedIds: string[] = [];
    let invalid: SyncRowError | undefined;
    for (let i = 0; i < items.length; i += 1) {
      const parsed = entry.parseEntry(items[i]);
      if (!parsed.ok) {
        invalid = new SyncRowError(entry.name, readRowId(items[i]), parsed.error);
        break;
      }
      rows.push(parsed);
      if (holdSynced(parsed)) touchedIds.push(parsed.id);
    }
    if (touchedIds.length > 0) {
      recomputeKeys(touchedIds);
    }
    if (invalid) throw invalid;
    return rows;
  }

  function beginPartitionRead(partition: string): FinishPartitionRead {
    const changed = new Set<string>();
    partitionReads.set(partition, changed);
    return (items, isComplete) => {
      if (partitionReads.get(partition) !== changed) return undefined;
      partitionReads.delete(partition);
      let firstInvalid: SyncRowError | undefined;
      const stored = new Set<string>();
      for (const raw of items) {
        const parsed = entry.parseEntry(raw);
        if (!parsed.ok) {
          firstInvalid ??= new SyncRowError(entry.name, readRowId(raw), parsed.error);
          continue;
        }
        if (changed.has(parsed.id) || !belongsTo(parsed.item, partition)) continue;
        stored.add(parsed.id);
        syncedRows.set(parsed.id, parsed.item);
      }
      const gone = isComplete
        ? [...syncedRows].flatMap(([id, item]) =>
            belongsTo(item, partition) && !stored.has(id) && !changed.has(id) ? [id] : [],
          )
        : [];
      for (const id of gone) syncedRows.delete(id);
      recomputeKeys([...stored, ...gone]);
      return firstInvalid;
    };
  }

  function dropPartition(partition: string): void {
    partitionReads.delete(partition);
    const dropped = [...syncedRows].flatMap(([id, item]) =>
      belongsTo(item, partition) ? [id] : [],
    );
    for (const id of dropped) syncedRows.delete(id);
    recomputeKeys(dropped);
  }

  function pruneSyncedExcept(keepIds: ReadonlySet<string>): void {
    const removed: string[] = [];
    for (const id of syncedRows.keys()) {
      if (!keepIds.has(id)) {
        removed.push(id);
      }
    }
    for (const id of removed) {
      syncedRows.delete(id);
    }
    if (removed.length > 0) {
      recomputeKeys(removed);
    }
  }

  function applySyncedChange(change: SyncChangeRecord): void {
    if (change.op === "delete") {
      syncedRows.delete(change.entityId);
      for (const changed of partitionReads.values()) changed.add(change.entityId);
      recomputeKeys([change.entityId]);
      return;
    }
    const parsed = entry.parseEntry(change.payload);
    if (!parsed.ok) throw new SyncRowError(entry.name, change.entityId, parsed.error);
    if (holdSynced(parsed)) recomputeKeys([parsed.id]);
  }

  const applyOptimistic: InternalCollectionState["applyOptimistic"] = (mutationId, op) => {
    let ops = optimisticByMutation.get(mutationId);
    if (!ops) {
      ops = [];
      optimisticByMutation.set(mutationId, ops);
      optimisticOrder.push(mutationId);
    }
    if (op.op === "upsert") {
      const parsed = entry.parseEntry(op.item);
      if (!parsed.ok) {
        throw new Error(`Invalid optimistic item for collection "${entry.name}".`);
      }
      ops.push({ op: "upsert", id: parsed.id, item: parsed.item });
      recomputeKeys([parsed.id]);
    } else {
      ops.push(op);
      recomputeKeys([op.id]);
    }
  };

  function clearOptimistic(mutationId: string): void {
    const ops = optimisticByMutation.get(mutationId);
    if (!ops) return;
    const affectedIds = ops.map((op) => op.id);
    optimisticByMutation.delete(mutationId);
    const index = optimisticOrder.indexOf(mutationId);
    if (index >= 0) optimisticOrder.splice(index, 1);
    recomputeKeys(affectedIds);
  }

  function clearAll(): void {
    cancelPendingBulkMirror();
    partitionReads.clear();
    syncedRows.clear();
    effectiveRows.clear();
    optimisticByMutation.clear();
    optimisticOrder.length = 0;
    if (writer) {
      writer.begin({ snapshot: true });
      renderedKeys.clear();
      writer.commit();
    } else {
      renderedKeys.clear();
    }
    invalidateCachedList();
    notify();
  }

  return {
    entry,
    get tanstack() {
      return (tanstack ??= createTanStackMirror());
    },
    syncedRows,
    effectiveRows,
    renderedKeys,
    optimisticOrder,
    optimisticByMutation,
    listeners,
    get writer() {
      return writer;
    },
    set writer(next) {
      writer = next;
    },
    getCachedList,
    isReady: () => readyFlag,
    recomputeKeys,
    replaceAllSynced,
    upsertSyncedBatch,
    beginPartitionRead,
    dropPartition,
    pruneSyncedExcept,
    applySyncedChange,
    applyOptimistic,
    clearOptimistic,
    clearAll,
  };
}
