import type { Collection } from "@tanstack/db";

import type {
  InternalCollectionState,
  WorkspaceSyncCollection,
  WorkspaceSyncCollectionDescriptor,
} from "./workspace-sync-collections.ts";

// Public typed facade over internal collection state, plus the internal TanStack registry that
// `@sigo/workspaces/headless` uses to bind readiness without exposing TanStack DB types.

// Internal registry allowing `@sigo/workspaces/headless` to inspect the backing TanStack DB collection
// without ever exposing TanStack DB types outside `@sigo/workspaces`.
const internalCollectionByFacade = new WeakMap<
  object,
  Collection<Record<string, unknown>, string>
>();
const internalStateByFacade = new WeakMap<object, InternalCollectionState>();

/** @internal Used only by `contexts/workspaces/src/headless/` to bind TanStack DB readiness. */
export function getInternalTanStackCollection(
  collection: object,
): Collection<Record<string, unknown>, string> | undefined {
  return internalCollectionByFacade.get(collection);
}

/** @internal Used only by `contexts/workspaces/src/headless/` to read readiness cleanly. */
export function isWorkspaceSyncCollectionReady(collection: object): boolean {
  return internalStateByFacade.get(collection)?.isReady() ?? true;
}

export function createTypedFacade<T extends Record<string, unknown>>(
  state: InternalCollectionState,
  descriptor: WorkspaceSyncCollectionDescriptor<T>,
): WorkspaceSyncCollection<T> {
  const localTypedItems = new WeakMap<Record<string, unknown>, T>();
  let cachedSource: readonly Record<string, unknown>[] | null = null;
  let cachedItems: readonly T[] = [];

  const readTypedItem = (value: Record<string, unknown>): T | undefined => {
    const known = descriptor.readTyped?.(value) ?? localTypedItems.get(value);
    if (known !== undefined) return known;
    const parsed = descriptor.schema.safeParse(value);
    if (!parsed.success) return undefined;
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
      if (!row) continue;
      const typed = readTypedItem(row);
      if (typed !== undefined) items.push(typed);
    }
    cachedSource = source;
    cachedItems = items;
    return items;
  };

  const facade: WorkspaceSyncCollection<T> = {
    name: descriptor.name,
    get: (id) => {
      const value = state.effectiveRows.get(id);
      if (!value) return undefined;
      return readTypedItem(value);
    },
    has: (id) => state.effectiveRows.has(id),
    list: readValidatedList,
    getState: readValidatedList,
    getInitialState: readValidatedList,
    get size() {
      return state.effectiveRows.size;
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
  internalCollectionByFacade.set(facade, state.tanstack);
  internalStateByFacade.set(facade, state);
  return facade;
}
