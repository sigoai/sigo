import { z } from "zod";
import type { StoreApi } from "zustand/vanilla";

import { createStore } from "./store.ts";

export interface SyncKeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  subscribe?(key: string, listener: () => void): () => void;
}

export interface PersistenceKey {
  name: string;
  medium: "localStorage" | "sessionStorage" | "expo-sqlite/kv-store";
  retention: "device" | "service" | "environment";
}

export interface PersistedStoreOptions<T> {
  key: PersistenceKey;
  schema: z.ZodType<T>;
  storage: SyncKeyValueStorage;
  defaultValue: T;
  storageReadFailureValue?: T;
  register?: boolean;
  version?: number;
  migrate?: (value: unknown, version: number) => unknown;
  decode?: (raw: string) => unknown;
  encode?: (value: T) => string;
}

export interface PersistedStore<T> extends Omit<StoreApi<T>, "setState"> {
  setState(value: T, replace?: true): void;
  update(write: (state: T) => T): void;
  rehydrate(): void;
  clear(options?: { failClosed?: boolean }): void;
  dispose(): void;
}

export class PersistedStoreError extends Error {
  constructor(key: string, cause: unknown) {
    super(`Could not persist ${key}.`, { cause });
    this.name = "PersistedStoreError";
  }
}

const envelope = z.object({ version: z.number().int().nonnegative(), data: z.unknown() });

export function createPersistedStore<T>(options: PersistedStoreOptions<T>): PersistedStore<T> {
  const { defaultValue, schema, storage, version, migrate } = options;
  const key = options.key.name;
  const decode: (raw: string) => unknown = options.decode ?? JSON.parse;
  let decodedSnapshot: { raw: string; value: T } | undefined;
  function read(): T {
    let raw: string | null;
    try {
      raw = storage.getItem(key);
    } catch {
      return options.storageReadFailureValue === undefined
        ? defaultValue
        : options.storageReadFailureValue;
    }
    if (raw === null) return defaultValue;
    if (decodedSnapshot?.raw === raw) return decodedSnapshot.value;
    let value = defaultValue;
    try {
      const decoded = decode(raw);
      let data = decoded;
      if (version !== undefined) {
        const parsed = envelope.safeParse(decoded);
        const source = parsed.success ? parsed.data : { version: 0, data: decoded };
        data = source.version === version ? source.data : migrate?.(source.data, source.version);
      }
      const checked = schema.safeParse(data);
      if (checked.success) value = checked.data;
    } catch {
      // The stored value or its migration can be malformed.
    }
    decodedSnapshot = { raw, value };
    return value;
  }
  const store = createStore(read, { register: options.register ?? false });
  const rehydrate = () => store.setState(read(), true);
  const unsubscribe = storage.subscribe?.(key, rehydrate);

  function persist(write: () => void) {
    try {
      write();
    } catch (cause) {
      throw new PersistedStoreError(key, cause);
    }
  }
  function setState(value: T) {
    const checked = schema.safeParse(value);
    if (!checked.success) throw new PersistedStoreError(key, checked.error);
    const state = checked.data;
    // Commit to storage before publishing so a failed write never emits a transient snapshot.
    persist(() => {
      const raw =
        version !== undefined
          ? JSON.stringify({ version, data: state })
          : (options.encode?.(state) ?? JSON.stringify(state));
      if (raw === undefined) throw new TypeError("The state has no serialized representation.");
      storage.setItem(key, raw);
      decodedSnapshot = { raw, value: state };
    });
    store.setState(state, true);
  }
  return {
    getState: store.getState,
    getInitialState: store.getInitialState,
    subscribe: store.subscribe,
    setState,
    update: (write) => setState(write(store.getState())),
    rehydrate,
    clear({ failClosed = false } = {}) {
      if (failClosed) store.setState(defaultValue, true);
      persist(() => storage.removeItem(key));
      decodedSnapshot = undefined;
      if (!failClosed) store.setState(defaultValue, true);
    },
    dispose() {
      store.dispose();
      unsubscribe?.();
    },
  };
}
