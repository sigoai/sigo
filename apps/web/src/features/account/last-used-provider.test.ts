import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  LAST_USED_PROVIDER_STORAGE_KEY,
  readLastUsedProvider,
  rehydrateLastUsedProviders,
  saveLastUsedProvider,
} from "./last-used-provider.ts";

beforeEach(() => {
  localStorage.clear();
  rehydrateLastUsedProviders();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  rehydrateLastUsedProviders();
});

test("stores and reads last used provider scoped by normalized service origin", () => {
  const serviceA = new URL("https://API.Sigo.sh:443/some/path?ignored=1");
  const serviceASame = new URL("https://api.sigo.sh");
  const serviceB = new URL("https://self-hosted.example.com:8443");

  expect(readLastUsedProvider(serviceA)).toBeUndefined();

  saveLastUsedProvider(serviceA, "github");
  expect(readLastUsedProvider(serviceASame)).toBe("github");
  expect(readLastUsedProvider("https://api.sigo.sh/login")).toBe("github");
  expect(readLastUsedProvider(serviceB)).toBeUndefined();

  saveLastUsedProvider(serviceB, "google");
  expect(readLastUsedProvider(serviceASame)).toBe("github");
  expect(readLastUsedProvider(serviceB)).toBe("google");

  saveLastUsedProvider(serviceASame, "google");
  expect(readLastUsedProvider(serviceA)).toBe("google");
});

test("ignores corrupted or unsupported stored values and clears stale hint for apple", () => {
  const service = new URL("https://api.sigo.sh");
  localStorage.setItem(LAST_USED_PROVIDER_STORAGE_KEY, "gitlab");
  rehydrateLastUsedProviders();
  expect(readLastUsedProvider(service)).toBeUndefined();

  localStorage.setItem(
    LAST_USED_PROVIDER_STORAGE_KEY,
    JSON.stringify({ "https://api.sigo.sh": "gitlab" }),
  );
  rehydrateLastUsedProviders();
  expect(readLastUsedProvider(service)).toBeUndefined();

  saveLastUsedProvider(service, "github");
  expect(readLastUsedProvider(service)).toBe("github");

  saveLastUsedProvider(service, "apple");
  expect(readLastUsedProvider(service)).toBeUndefined();
});

test("ignores opaque or malformed service origins", () => {
  saveLastUsedProvider(new URL("about:blank"), "github");
  expect(readLastUsedProvider(new URL("about:blank"))).toBeUndefined();

  saveLastUsedProvider("not a url", "github");
  expect(readLastUsedProvider("not a url")).toBeUndefined();
  expect(localStorage.length).toBe(0);
});

test("degrades gracefully when localStorage methods throw", () => {
  const service = new URL("https://api.sigo.sh");
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new DOMException("blocked", "SecurityError");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("quota exceeded", "QuotaExceededError");
  });
  vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
    throw new DOMException("blocked", "SecurityError");
  });

  rehydrateLastUsedProviders();
  expect(() => saveLastUsedProvider(service, "github")).not.toThrow();
  expect(() => saveLastUsedProvider(service, "apple")).not.toThrow();
  expect(readLastUsedProvider(service)).toBeUndefined();
});

test("degrades gracefully when accessing global localStorage getter throws or is undefined", () => {
  const service = new URL("https://api.sigo.sh");
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  try {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("Access is denied for this document.", "SecurityError");
      },
    });
    rehydrateLastUsedProviders();
    expect(() => saveLastUsedProvider(service, "github")).not.toThrow();
    expect(readLastUsedProvider(service)).toBeUndefined();

    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: undefined,
    });
    rehydrateLastUsedProviders();
    expect(() => saveLastUsedProvider(service, "github")).not.toThrow();
    expect(readLastUsedProvider(service)).toBeUndefined();
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
  }
});
