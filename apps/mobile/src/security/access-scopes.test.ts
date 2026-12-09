import { queryKeys, remoteAccessStorageKey, remoteEnvironmentKey } from "@sigo/state/react";
import { createTestQueryClient } from "@sigo/state/testing";
import { deleteItemAsync, setItemAsync } from "expo-secure-store";
import { expect, it, vi } from "vitest";

import { lastTerminalStore } from "../storage/preferences-storage.ts";
import { terminalLink } from "../terminal-link.ts";
import {
  authorizeMobileEnvironment,
  bindMobileAccessQueries,
  restoreMobileAccessFences,
  clearMobileEnvironment,
  clearMobileService,
  loadMobileSnapshotKey,
  mobileAccess,
  saveMobileSnapshotKey,
} from "./access-scopes.ts";

const { storage, sqlite, errors, resetBots } = vi.hoisted(() => ({
  storage: new Map<string, string>(),
  sqlite: new Map<string, string>(),
  errors: { remove: "" },
  resetBots: vi.fn(),
}));

vi.mock("@sigo/bots/headless", () => ({ botCleanup: { resetEnvironment: resetBots } }));
vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    getAllKeysSync: () => [...sqlite.keys()],
    getItemSync: (key: string) => sqlite.get(key) ?? null,
    setItemSync: (key: string, value: string) => sqlite.set(key, value),
    removeItemSync(key: string) {
      if (errors.remove === key) throw new Error("SQLite unavailable");
      sqlite.delete(key);
    },
  },
}));

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(async (name: string) => storage.get(name) ?? null),
  setItemAsync: vi.fn(async (name: string, value: string) => {
    storage.set(name, value);
  }),
  deleteItemAsync: vi.fn(async (name: string) => {
    storage.delete(name);
  }),
}));

it("erases only the revoked Computer across a late SecureStore write and a deletion retry", async () => {
  const victim = mobileAccess.lease({ origin: "https://a.test", environmentId: "collision" });
  const peer = mobileAccess.lease({ origin: "https://a.test", environmentId: "peer" });
  const other = mobileAccess.lease({ origin: "https://b.test", environmentId: "collision" });
  const firstKey = "A".repeat(43);
  const otherKey = "B".repeat(43);
  storage.set("sigo.snapshot-key.collision", firstKey);
  storage.set("sigo.snapshot-key.unknown", firstKey);
  expect(await loadMobileSnapshotKey(victim)).toBeUndefined();
  expect(await loadMobileSnapshotKey(other)).toBeUndefined();
  await saveMobileSnapshotKey(peer, firstKey);
  await saveMobileSnapshotKey(other, otherKey);

  const pending = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  vi.mocked(setItemAsync).mockImplementationOnce(async (name, value) => {
    started.resolve();
    await pending.promise;
    storage.set(name, value);
  });
  const write = saveMobileSnapshotKey(victim, firstKey);
  await started.promise;
  const firstErase = clearMobileEnvironment(victim);
  expect(victim.signal.aborted).toBe(true);
  expect(await loadMobileSnapshotKey(victim)).toBeUndefined();
  pending.resolve();
  vi.mocked(deleteItemAsync).mockRejectedValueOnce(new Error("SecureStore unavailable"));
  await Promise.allSettled([write, firstErase]);

  expect(await loadMobileSnapshotKey(mobileAccess.lease(victim.scope))).toBeUndefined();
  await authorizeMobileEnvironment(victim.scope);
  expect(await loadMobileSnapshotKey(mobileAccess.lease(victim.scope))).toBeUndefined();
  expect(await loadMobileSnapshotKey(peer)).toBe(firstKey);
  expect(storage.has("sigo.snapshot-key.collision")).toBe(false);
  expect(storage.get("sigo.snapshot-key.unknown")).toBe(firstKey);
  storage.set("sigo.snapshot-key.peer", firstKey);
  expect(await loadMobileSnapshotKey(other)).toBe(otherKey);
  await clearMobileService(peer.scope.origin);
  expect(storage.has("sigo.snapshot-key.peer")).toBe(false);
  expect(await loadMobileSnapshotKey(peer)).toBeUndefined();
  expect(await loadMobileSnapshotKey(other)).toBe(otherKey);
});

it("clears protected memory and retries SQLite erasure before the closed Computer can reopen", async () => {
  const target = { origin: "https://sqlite.test", environmentId: "old" };
  const lease = mobileAccess.lease(target);
  const cache = createTestQueryClient();
  const unbind = bindMobileAccessQueries(cache);
  const key = queryKeys.environment(remoteEnvironmentKey(target), "bots", "detail");
  const link = terminalLink(new URL(target.origin), target.environmentId, {
    environmentId: target.environmentId,
    coreId: "c",
    address: "t",
  });
  lastTerminalStore.setState(link.href);
  cache.setQueryData(key, "Protected conversation");
  errors.remove = "sigo.last-terminal-link";

  try {
    await clearMobileEnvironment(lease);
    expect(lease.signal.aborted).toBe(true);
    expect(lastTerminalStore.getState()).toBeNull();
    expect(cache.getQueryData(key)).toBeUndefined();
    expect(resetBots).toHaveBeenCalledWith(cache, remoteEnvironmentKey(target));
    await expect(authorizeMobileEnvironment(target)).rejects.toThrow("sigo.last-terminal-link");
    expect(mobileAccess.lease(target).signal.aborted).toBe(true);
    expect(sqlite.get("sigo.last-terminal-link")).toBe(link.href);

    errors.remove = "";
    await authorizeMobileEnvironment(target);
    expect(mobileAccess.lease(target).signal.aborted).toBe(false);
    expect(sqlite.has("sigo.last-terminal-link")).toBe(false);
  } finally {
    errors.remove = "";
    unbind();
    cache.clear();
  }
});

it("restores a valid persisted revocation after a malformed SQLite record", async () => {
  const scope = { origin: "https://restore.test", environmentId: "persisted" };
  const good = "sigo.access-fence.environment." + remoteAccessStorageKey(scope);
  const bad = "sigo.access-fence.environment.invalid";
  sqlite.set(bad, "{bad JSON");
  sqlite.set(good, JSON.stringify({ kind: "environment", ...scope }));
  try {
    restoreMobileAccessFences();
    expect(mobileAccess.lease(scope).signal.aborted).toBe(true);
    await authorizeMobileEnvironment(scope);
    expect(sqlite.has(good)).toBe(false);
  } finally {
    sqlite.delete(bad);
  }
});

it("composes context cleanup participants for Environment revokes and Service clears", async () => {
  const scope = { origin: "https://participants.test", environmentId: "cloud_a" };
  const cache = createTestQueryClient();
  const status = queryKeys.service(scope.origin, "cloud", "status", scope.environmentId);
  const siblingStatus = queryKeys.service(scope.origin, "cloud", "status", "cloud_b");
  const session = queryKeys.service(scope.origin, "accounts", "session");
  cache.setQueryData(status, { state: "running" });
  cache.setQueryData(siblingStatus, { state: "running" });
  cache.setQueryData(session, { name: "Current Account" });
  const unbind = bindMobileAccessQueries(cache);
  try {
    await clearMobileEnvironment(mobileAccess.lease(scope));
    expect(cache.getQueryData(status)).toBeUndefined();
    expect(cache.getQueryData(siblingStatus)).toEqual({ state: "running" });
    expect(cache.getQueryData(session)).toEqual({ name: "Current Account" });

    await clearMobileService(scope.origin);
    expect(cache.getQueryCache().find({ queryKey: session, exact: true })).toBeDefined();
    expect(cache.getQueryData(session)).toBeNull();
    expect(cache.getQueryData(siblingStatus)).toBeUndefined();
  } finally {
    unbind();
    cache.clear();
  }
});

it("skips a well-formed marker under a mismatched key and still restores both scope kinds", async () => {
  const environment = { origin: "https://skip.test", environmentId: "kept" };
  const service = "https://skip-service.test";
  const environmentKey = "sigo.access-fence.environment." + remoteAccessStorageKey(environment);
  const serviceKey = "sigo.access-fence.service." + encodeURIComponent(service);
  const misplaced = "sigo.access-fence.environment.misplaced";
  const invalid = "sigo.access-fence.service.invalid";
  sqlite.set(misplaced, JSON.stringify({ kind: "environment", ...environment }));
  sqlite.set(invalid, JSON.stringify({ kind: "service", origin: "not a url" }));
  sqlite.set(environmentKey, JSON.stringify({ kind: "environment", ...environment }));
  sqlite.set(serviceKey, JSON.stringify({ kind: "service", origin: service }));
  const cache = createTestQueryClient();
  const unbind = bindMobileAccessQueries(cache);
  try {
    restoreMobileAccessFences();
    expect(mobileAccess.lease(environment).signal.aborted).toBe(true);
    expect(mobileAccess.lease({ origin: service, environmentId: "any" }).signal.aborted).toBe(true);

    await authorizeMobileEnvironment(environment);
    expect(mobileAccess.lease(environment).signal.aborted).toBe(false);
    expect(sqlite.has(environmentKey)).toBe(false);
    expect(sqlite.has(misplaced)).toBe(true);
    expect(sqlite.has(invalid)).toBe(true);
    expect(sqlite.has(serviceKey)).toBe(true);
  } finally {
    sqlite.delete(misplaced);
    sqlite.delete(invalid);
    sqlite.delete(serviceKey);
    unbind();
    cache.clear();
  }
});

it("persists closes in SQLite and rejects authorization when marker removal fails", async () => {
  const scope = { origin: "https://persist.test", environmentId: "closed" };
  const key = "sigo.access-fence.environment." + remoteAccessStorageKey(scope);
  await clearMobileEnvironment(mobileAccess.lease(scope));
  expect(JSON.parse(sqlite.get(key) ?? "null")).toEqual({ kind: "environment", ...scope });

  errors.remove = key;
  try {
    await expect(authorizeMobileEnvironment(scope)).rejects.toThrow("SQLite unavailable");
    expect(mobileAccess.isClosed(scope)).toBe(true);
    expect(mobileAccess.lease(scope).signal.aborted).toBe(true);
    expect(sqlite.has(key)).toBe(true);
  } finally {
    errors.remove = "";
  }
  await authorizeMobileEnvironment(scope);
  expect(mobileAccess.lease(scope).signal.aborted).toBe(false);
  expect(sqlite.has(key)).toBe(false);
});
