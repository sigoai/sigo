import { expect, it, vi } from "vitest";
import { z } from "zod";

import {
  createKeyedStore,
  createPersistedStore,
  createStore,
  PersistedStoreError,
} from "./index.ts";
import { installMemoryLocalStorage, resetRegisteredStores } from "./testing.ts";

it("publishes a synchronous state update", () => {
  const store = createStore(() => ({ count: 0 }));
  const listener = vi.fn();
  store.subscribe(listener);
  store.setState({ count: 1 });
  expect(listener).toHaveBeenCalledWith({ count: 1 }, { count: 0 });
});

it("publishes a batch once to the affected key and retains its value without subscribers", () => {
  const store = createKeyedStore<string, string>();
  const left = vi.fn();
  const right = vi.fn();
  const unsubscribe = store.subscribe("left", left);
  store.subscribe("right", right);
  store.batch(() => {
    store.set("left", "first");
    store.set("left", "final");
  });
  store.set("left", "final");
  expect(left).toHaveBeenCalledExactlyOnceWith("final", undefined);
  expect(right).not.toHaveBeenCalled();
  unsubscribe();
  expect(store.get("left")).toBe("final");
});

it("loads and rehydrates validated preferences, preserving state if storage rejects a write", () => {
  let stored = "{broken";
  const storage = {
    getItem: () => stored,
    setItem() {
      throw new Error("disk full");
    },
    removeItem() {},
  };
  const store = createPersistedStore({
    key: { name: "count", medium: "localStorage", retention: "device" },
    schema: z.number().int().min(0).max(10),
    defaultValue: 3,
    storage,
  });
  expect(store.getState()).toBe(3);
  expect(() => store.setState(6, true)).toThrow(PersistedStoreError);
  expect(store.getState()).toBe(3);
  stored = "7";
  store.rehydrate();
  expect(store.getState()).toBe(7);
  stored = "100";
  store.rehydrate();
  expect(store.getState()).toBe(3);
});

it("distinguishes storage read failures and preserves snapshots for unchanged bytes", () => {
  let raw: string | null = '{"count":1}';
  let unavailable = false;
  const store = createPersistedStore({
    key: { name: "count", medium: "localStorage", retention: "device" },
    schema: z.object({ count: z.number() }).nullable(),
    defaultValue: { count: 0 },
    storageReadFailureValue: null,
    storage: {
      getItem() {
        if (unavailable) throw new Error("unavailable");
        return raw;
      },
      setItem(_key, value) {
        raw = value;
      },
      removeItem() {
        raw = null;
      },
    },
  });
  const snapshot = store.getState();
  store.rehydrate();
  expect(store.getState()).toBe(snapshot);
  store.setState({ count: 2 });
  const written = store.getState();
  store.rehydrate();
  expect(store.getState()).toBe(written);
  unavailable = true;
  store.rehydrate();
  expect(store.getState()).toBeNull();
  unavailable = false;
  raw = "broken";
  store.rehydrate();
  expect(store.getState()).toEqual({ count: 0 });
  raw = null;
  store.rehydrate();
  expect(store.getState()).toEqual({ count: 0 });
});

it("resets registered state, releases its listeners, and leaves disposed stores alone", () => {
  const registered = createStore(() => 1, { register: true });
  const disposed = createStore(() => 2, { register: true });
  registered.setState(9, true);
  disposed.setState(10, true);
  const listener = vi.fn();
  registered.subscribe(listener);
  disposed.dispose();

  resetRegisteredStores();
  expect(registered.getState()).toBe(1);
  expect(disposed.getState()).toBe(10);
  registered.setState(5, true);
  expect(listener).not.toHaveBeenCalled();
  registered.dispose();
});

it("replaces an existing global storage accessor without reading it", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      throw new Error("runtime storage must not be read");
    },
  });
  try {
    const storage = installMemoryLocalStorage();
    storage.setItem("count", "9");
    expect(globalThis.localStorage.getItem("count")).toBe("9");
    expect(storage.key(0)).toBe("count");
    expect(storage.length).toBe(1);
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
