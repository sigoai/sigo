import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { createElement, type ReactElement, type ReactNode } from "react";

import type { AccessFenceEntry, AccessFenceState, AccessFenceStore } from "./access-lifecycle.ts";
import { remoteAccessStorageKey, type AccessScopeCleanup } from "./access-scope.ts";
import type { SyncKeyValueStorage } from "./persisted-store.ts";
import { createSigoQueryClient } from "./query-client.ts";

export { resetRegisteredStores } from "./store.ts";

export function createMemoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    key: (index) => [...items.keys()][index] ?? null,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
    clear: () => items.clear(),
  };
}

export function installMemoryLocalStorage(): Storage {
  const storage = createMemoryStorage();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: storage,
  });
  return storage;
}

export function createMemoryKeyValueStorage(): SyncKeyValueStorage {
  return createMemoryStorage();
}

export function createTestQueryClient(): QueryClient {
  return createSigoQueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { gcTime: Infinity },
    },
  });
}

export interface TestQueryProviderProps {
  client: QueryClient;
  children?: ReactNode;
}

export function TestQueryProvider({ client, children }: TestQueryProviderProps): ReactElement {
  return createElement(QueryClientProvider, { client }, children);
}

export interface MemoryAccessFenceStore extends AccessFenceStore {
  subscribe(
    onExternalChange: (scope: AccessScopeCleanup, state: AccessFenceState) => void,
  ): () => void;
  /** Simulates another process (e.g. a browser tab) changing a fence, then notifies subscribers. */
  changeExternally(scope: AccessScopeCleanup, state: AccessFenceState, reason?: unknown): void;
}

function fenceKey(scope: AccessScopeCleanup): string {
  return scope.kind === "service"
    ? `service:${scope.origin}`
    : `environment:${remoteAccessStorageKey(scope)}`;
}

export function createMemoryAccessFenceStore(
  initial: readonly AccessFenceEntry[] = [],
): MemoryAccessFenceStore {
  const closed = new Map<string, AccessFenceEntry>();
  const listeners = new Set<(scope: AccessScopeCleanup, state: AccessFenceState) => void>();
  const markClosed = (scope: AccessScopeCleanup, reason?: unknown) =>
    void closed.set(fenceKey(scope), reason === undefined ? { scope } : { scope, reason });
  const markOpen = (scope: AccessScopeCleanup) => void closed.delete(fenceKey(scope));
  for (const { scope, reason } of initial) markClosed(scope, reason);
  return {
    markClosed,
    markOpen,
    list: () => [...closed.values()],
    subscribe(onExternalChange) {
      listeners.add(onExternalChange);
      return () => listeners.delete(onExternalChange);
    },
    changeExternally(scope, state, reason) {
      if (state === "closed") markClosed(scope, reason);
      else markOpen(scope);
      for (const listener of listeners) listener(scope, state);
    },
  };
}
