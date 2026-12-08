import type { StoreApi } from "zustand/vanilla";
import { shallow } from "zustand/vanilla/shallow";

import { createStore } from "./store.ts";

type Listener<T> = (value: T | undefined, previous: T | undefined) => void;
type Timer = ReturnType<typeof setTimeout>;
interface Cell<T> {
  store: StoreApi<T | undefined>;
  references: number;
  timer: Timer | undefined;
}

export interface KeyedStoreOptions<T> {
  equals?: (left: T | undefined, right: T | undefined) => boolean;
  idleMs?: number;
}

export interface KeyedStore<K, T> {
  get(key: K): T | undefined;
  set(key: K, value: T): void;
  delete(key: K): void;
  subscribe(key: K, listener: Listener<T>): () => void;
  batch<R>(write: () => R): R;
  clear(): void;
}

/** Retain projection values until deleted. Allocate per-key subscription cells only as needed. */
export function createKeyedStore<K, T>(options?: KeyedStoreOptions<T>): KeyedStore<K, T> {
  const equals = options?.equals ?? shallow;
  const values = new Map<K, T>();
  const cells = new Map<K, Cell<T>>();
  const dirty = new Set<K>();
  let depth = 0;
  let flushing = false;
  function flush() {
    if (depth || flushing) return;
    flushing = true;
    try {
      for (const key of dirty) {
        dirty.delete(key);
        const cell = cells.get(key);
        const value = values.get(key);
        if (cell && !equals(cell.store.getState(), value)) cell.store.setState(value, true);
      }
    } finally {
      flushing = false;
    }
  }
  function batch<R>(write: () => R): R {
    depth++;
    try {
      return write();
    } finally {
      depth--;
      flush();
    }
  }
  return {
    get: (key) => values.get(key),
    set(key, value) {
      if (equals(values.get(key), value)) return;
      values.set(key, value);
      dirty.add(key);
      flush();
    },
    delete(key) {
      if (!values.delete(key)) return;
      dirty.add(key);
      flush();
    },
    subscribe(key, listener) {
      const existing = cells.get(key);
      const cell = existing ?? {
        store: createStore(() => values.get(key)),
        references: 0,
        timer: undefined,
      };
      if (!existing) cells.set(key, cell);
      clearTimeout(cell.timer);
      cell.references++;
      const unsubscribe = cell.store.subscribe(listener);
      let subscribed = true;
      return () => {
        if (!subscribed) return;
        subscribed = false;
        unsubscribe();
        if (--cell.references === 0) {
          cell.timer = setTimeout(() => cells.delete(key), options?.idleMs ?? 1_000);
        }
      };
    },
    batch,
    clear() {
      batch(() => {
        for (const key of values.keys()) dirty.add(key);
        values.clear();
      });
    },
  };
}
