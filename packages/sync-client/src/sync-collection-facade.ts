import type { Collection } from "@tanstack/db";

import type {
  InternalCollectionState,
  SyncCollection,
  SyncCollectionDescriptor,
  SyncPartitionedCollectionDescriptor,
} from "./sync-collections.ts";
import { readRowId, SyncRowError } from "./sync-row-error.ts";

const internalStateByFacade = new WeakMap<object, InternalCollectionState>();

/** @internal Supports React bindings without exposing TanStack DB through the collection API. */
export function getInternalTanStackCollection(
  collection: object,
): Collection<Record<string, unknown>, string> | undefined {
  return internalStateByFacade.get(collection)?.tanstack;
}

/** @internal Reads readiness without exposing the backing collection. */
export function isSyncCollectionReady(collection: object): boolean {
  return internalStateByFacade.get(collection)?.isReady() ?? true;
}

/** With a `partition`, the collection has only the rows of it. */
export function createTypedFacade<T extends Record<string, unknown>>(
  state: InternalCollectionState,
  descriptor: SyncCollectionDescriptor<T> | SyncPartitionedCollectionDescriptor<T>,
  reportInvalidRow: (error: SyncRowError) => void,
  partition?: string,
): SyncCollection<T> {
  const belongs = (row: Record<string, unknown> | undefined): row is Record<string, unknown> =>
    row !== undefined && (partition === undefined || descriptor.partitionOf?.(row) === partition);
  const reportedRows = new WeakSet<Record<string, unknown>>();
  const localTypedItems = new WeakMap<Record<string, unknown>, T>();
  let cachedSource: readonly Record<string, unknown>[] | null = null;
  let cachedItems: readonly T[] = [];

  const readTypedItem = (value: Record<string, unknown>): T | undefined => {
    const known = descriptor.readTyped?.(value) ?? localTypedItems.get(value);
    if (known !== undefined) return known;
    const parsed = descriptor.schema.safeParse(value);
    if (!parsed.success) {
      // Reads repeat on every render, so report each stored row once.
      if (!reportedRows.has(value)) {
        reportedRows.add(value);
        reportInvalidRow(new SyncRowError(descriptor.name, readRowId(value), parsed.error));
      }
      return undefined;
    }
    localTypedItems.set(value, parsed.data);
    return parsed.data;
  };

  const readValidatedList = (): readonly T[] => {
    const source = state.getCachedList();
    if (cachedSource === source) {
      return cachedItems;
    }
    const items: T[] = [];
    for (let i = 0; i < source.length; i += 1) {
      const row = source[i];
      if (!belongs(row)) continue;
      const typed = readTypedItem(row);
      if (typed !== undefined) items.push(typed);
    }
    cachedSource = source;
    cachedItems = items;
    return items;
  };

  const facade: SyncCollection<T> = {
    name: descriptor.name,
    get: (id) => {
      const value = state.effectiveRows.get(id);
      if (!belongs(value)) return undefined;
      return readTypedItem(value);
    },
    has: (id) => belongs(state.effectiveRows.get(id)),
    getConfirmed: (id) => {
      const value = state.syncedRows.get(id);
      return belongs(value) ? readTypedItem(value) : undefined;
    },
    list: readValidatedList,
    getState: readValidatedList,
    getInitialState: readValidatedList,
    get size() {
      return partition === undefined ? state.effectiveRows.size : readValidatedList().length;
    },
    subscribe: (listener) => {
      state.listeners.add(listener);
      return () => {
        state.listeners.delete(listener);
      };
    },
    applyOptimisticUpsert: (mutationId, item) => {
      localTypedItems.set(item, item);
      descriptor.rememberTyped?.(item);
      state.applyOptimistic(mutationId, { op: "upsert", item });
    },
    applyOptimisticPatch: (mutationId, id, patch, when) =>
      state.applyOptimistic(mutationId, {
        op: "patch",
        id,
        patch,
        ...(when !== undefined && { when }),
      }),
    applyOptimisticDelete: (mutationId, id) =>
      state.applyOptimistic(mutationId, { op: "delete", id }),
    clearOptimistic: (mutationId) => state.clearOptimistic(mutationId),
  };
  internalStateByFacade.set(facade, state);
  return facade;
}
