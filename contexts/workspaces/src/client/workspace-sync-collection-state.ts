import { createCollection } from "@tanstack/db";

import type { WorkspaceChangeRecord } from "../sync-contract.ts";
import {
  stripVirtualProps,
  type InternalCollectionState,
  type InternalOptimisticOp,
  type SyncWriter,
  type WorkspaceSyncCollectionEntry,
} from "./workspace-sync-collections.ts";
import {
  applyFieldPatch,
  matchesPatchConditions,
  type WorkspacePatchCondition,
} from "./workspace-sync-patch.ts";

// Internal per-collection synced rows, optimistic overlay, and TanStack DB mirror.

export function createInternalCollection(
  workspaceId: string,
  entry: WorkspaceSyncCollectionEntry,
  notifyCollection: (notify: () => void) => void,
): InternalCollectionState {
  const syncedRows = new Map<string, Record<string, unknown>>();
  const effectiveRows = new Map<string, Record<string, unknown>>();
  const renderedKeys = new Set<string>();
  const optimisticOrder: string[] = [];
  const optimisticByMutation = new Map<string, InternalOptimisticOp[]>();
  const listeners = new Set<() => void>();

  let writer: SyncWriter<Record<string, unknown>> | null = null;
  let readyFlag = false;
  let cachedList: readonly Record<string, unknown>[] | null = null;
  let cancelBulkMirror: (() => void) | null = null;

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

  const tanstack = createCollection<Record<string, unknown>, string>({
    id: `workspace:${workspaceId}:${entry.name}`,
    getKey: (item) => {
      const knownKey = entry.readKey?.(item);
      if (knownKey !== undefined) {
        return knownKey;
      }
      const parsed = entry.parseEntry(stripVirtualProps(item));
      if (!parsed) {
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
        readyFlag = true;
        markReady();
      },
    },
  });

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
          case "patch": {
            if (!current) break;
            if (op.when && !matchesPatchConditions(current, op.when)) break;
            const parsed = entry.parseEntry(applyFieldPatch(current, op.patch));
            if (parsed && parsed.id === id) {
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
        renderedKeys.add(id);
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

  function replaceAllSynced(items: readonly Record<string, unknown>[]): void {
    cancelPendingBulkMirror();
    syncedRows.clear();
    for (let i = 0; i < items.length; i += 1) {
      const raw = items[i];
      const parsed = entry.parseEntry(raw);
      if (!parsed) continue;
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
      return;
    }

    if (writer) {
      flushTanStackSnapshot();
    } else {
      renderedKeys.clear();
      for (const id of effectiveRows.keys()) {
        renderedKeys.add(id);
      }
    }
    invalidateCachedList();
    notify();
  }

  function upsertSyncedBatch(items: readonly Record<string, unknown>[]): string[] {
    const touchedIds: string[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const parsed = entry.parseEntry(items[i]);
      if (!parsed) continue;
      syncedRows.set(parsed.id, parsed.item);
      touchedIds.push(parsed.id);
    }
    if (touchedIds.length > 0) {
      recomputeKeys(touchedIds);
    }
    return touchedIds;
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

  function applySyncedChange(change: WorkspaceChangeRecord): void {
    if (change.op === "delete") {
      syncedRows.delete(change.entityId);
      recomputeKeys([change.entityId]);
      return;
    }
    const parsed = entry.parseEntry(change.payload);
    if (!parsed) return;
    syncedRows.set(parsed.id, parsed.item);
    recomputeKeys([parsed.id]);
  }

  function applyOptimistic(
    mutationId: string,
    op:
      | { readonly op: "upsert"; readonly item: Record<string, unknown> }
      | { readonly op: "delete"; readonly id: string }
      | {
          readonly op: "patch";
          readonly id: string;
          readonly patch: Record<string, unknown>;
          readonly when?: readonly WorkspacePatchCondition[] | undefined;
        },
  ): void {
    let ops = optimisticByMutation.get(mutationId);
    if (!ops) {
      ops = [];
      optimisticByMutation.set(mutationId, ops);
      optimisticOrder.push(mutationId);
    }
    if (op.op === "upsert") {
      const parsed = entry.parseEntry(op.item);
      if (!parsed) {
        throw new Error(`Invalid optimistic item for collection "${entry.name}".`);
      }
      ops.push({ op: "upsert", id: parsed.id, item: parsed.item });
      recomputeKeys([parsed.id]);
    } else if (op.op === "delete") {
      ops.push({ op: "delete", id: op.id });
      recomputeKeys([op.id]);
    } else {
      ops.push({
        op: "patch",
        id: op.id,
        patch: op.patch,
        ...(op.when !== undefined && { when: op.when }),
      });
      recomputeKeys([op.id]);
    }
  }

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
    tanstack,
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
    pruneSyncedExcept,
    applySyncedChange,
    applyOptimistic,
    clearOptimistic,
    clearAll,
  };
}
