import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { createElement, type ReactElement, type ReactNode } from "react";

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
