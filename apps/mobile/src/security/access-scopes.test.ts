import { createHash } from "node:crypto";

import { AccessRefused } from "@sigo/access/client";
import { accountQueryKeys } from "@sigo/accounts/headless";
import { queryKeys, remoteAccessStorageKey, remoteEnvironmentKey } from "@sigo/state/react";
import { createTestQueryClient } from "@sigo/state/testing";
import type { TerminalInbox } from "@sigo/terminals/contract";
import { deleteItemAsync, setItemAsync } from "expo-secure-store";
import { expect, it, vi } from "vitest";

import { inboxSnapshotStorageKey } from "../storage/inbox-snapshot-cache.ts";
import { botDrafts, terminalDrafts } from "../terminal-drafts.ts";
import { terminalHistory } from "../terminal-history.ts";
import {
  authorizeMobileEnvironment,
  authorizeMobileService,
  bindMobileAccessQueries,
  commitMobileServiceReplacement,
  createMobileInboxSnapshotCache,
  restoreMobileAccessFences,
  clearMobileEnvironment,
  clearMobileService,
  loadMobileSnapshotKey,
  mobileAccess,
  saveMobileSnapshotKey,
} from "./access-scopes.ts";

const { storage, sqlite, errors, resetBots, bearers } = vi.hoisted(() => ({
  storage: new Map<string, string>(),
  bearers: new Map<string, string>(),
  sqlite: new Map<string, string>(),
  errors: { remove: "" },
  resetBots: vi.fn(),
}));

vi.mock("../account/account-client.ts", () => ({
  readStoredBearer: (service: URL) => bearers.get(service.origin),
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
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 4,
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
  const inboxCache = createMobileInboxSnapshotCache(target.origin);
  await inboxCache.save(target.environmentId, sampleInbox(target.environmentId, "Protected task"));
  const cacheKey = inboxSnapshotStorageKey(target);
  cache.setQueryData(key, "Protected conversation");
  errors.remove = cacheKey;

  try {
    await clearMobileEnvironment(lease);
    expect(lease.signal.aborted).toBe(true);
    expect(inboxCache.load(target.environmentId)).toBeUndefined();
    expect(cache.getQueryData(key)).toBeUndefined();
    expect(resetBots).toHaveBeenCalledWith(cache, remoteEnvironmentKey(target));
    await expect(authorizeMobileEnvironment(target)).rejects.toThrow("SQLite unavailable");
    expect(mobileAccess.lease(target).signal.aborted).toBe(true);
    expect(sqlite.has(cacheKey)).toBe(true);

    errors.remove = "";
    await authorizeMobileEnvironment(target);
    expect(mobileAccess.lease(target).signal.aborted).toBe(false);
    expect(sqlite.has(cacheKey)).toBe(false);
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

function sampleInbox(environmentId: string, title: string): TerminalInbox {
  return {
    entries: [
      {
        reference: { environmentId, coreId: "core-1", terminalId: "t1" },
        createdAt: 1_700_000_000_000,
        group: "active",
        state: "in_progress",
        title,
        agent: "claude",
        kind: null,
        message: "sensitive prompt",
        progress: null,
        since: 1_700_000_001_000,
        turn: 1,
        parent: null,
        cwd: "/Users/me/project",
        request: null,
        mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
      },
    ],
    fallback: null,
  };
}

it("wipes only the revoked Computer's offline Inbox cache on AccessRefused and clears all Service caches on sign-out", async () => {
  const originA = "https://inbox-a.test";
  const originB = "https://inbox-b.test";
  const cacheA = createMobileInboxSnapshotCache(originA);
  const cacheB = createMobileInboxSnapshotCache(originB);
  const victim = { origin: originA, environmentId: "vps-revoked" };
  const sibling = { origin: originA, environmentId: "mac-trusted" };
  const otherService = { origin: originB, environmentId: "vps-revoked" };

  await cacheA.save(victim.environmentId, sampleInbox(victim.environmentId, "Revoked task"));
  await cacheA.save(sibling.environmentId, sampleInbox(sibling.environmentId, "Sibling task"));
  await cacheB.save(
    otherService.environmentId,
    sampleInbox(otherService.environmentId, "Other service task"),
  );

  expect(cacheA.load(victim.environmentId)?.entries[0]?.title).toBe("Revoked task");
  expect(cacheA.load(sibling.environmentId)?.entries[0]?.title).toBe("Sibling task");
  expect(cacheB.load(otherService.environmentId)?.entries[0]?.title).toBe("Other service task");

  // Single-computer AccessRefused erases only that (origin, environmentId) cache.
  await clearMobileEnvironment(mobileAccess.lease(victim), new AccessRefused("device_revoked"));
  expect(sqlite.has(inboxSnapshotStorageKey(victim))).toBe(false);
  expect(cacheA.load(victim.environmentId)).toBeUndefined();
  expect(cacheA.load(sibling.environmentId)?.entries[0]?.title).toBe("Sibling task");
  expect(cacheB.load(otherService.environmentId)?.entries[0]?.title).toBe("Other service task");

  // Writes to the closed computer are ignored fail-closed.
  await cacheA.save(victim.environmentId, sampleInbox(victim.environmentId, "Late write"));
  expect(sqlite.has(inboxSnapshotStorageKey(victim))).toBe(false);

  // Sign-out / delete-account clears all offline Inbox caches for originA without touching originB.
  await clearMobileService(originA);
  expect(sqlite.has(inboxSnapshotStorageKey(sibling))).toBe(false);
  expect(cacheA.load(sibling.environmentId)).toBeUndefined();
  expect(cacheB.load(otherService.environmentId)?.entries[0]?.title).toBe("Other service task");

  await clearMobileService(originB);
  expect(sqlite.has(inboxSnapshotStorageKey(otherService))).toBe(false);
});

it("keeps the access fence closed when offline Inbox cache deletion throws until retry succeeds", async () => {
  const origin = "https://inbox-fail-closed.test";
  const scope = { origin, environmentId: "vps-retry" };
  const cache = createMobileInboxSnapshotCache(origin);
  await cache.save(scope.environmentId, sampleInbox(scope.environmentId, "Cached task"));

  const cacheKey = inboxSnapshotStorageKey(scope);
  expect(sqlite.has(cacheKey)).toBe(true);
  errors.remove = cacheKey;

  try {
    await clearMobileEnvironment(mobileAccess.lease(scope), new AccessRefused("device_revoked"));
    expect(mobileAccess.isClosed(scope)).toBe(true);
    expect(cache.load(scope.environmentId)).toBeUndefined();
    await expect(authorizeMobileEnvironment(scope)).rejects.toThrow("SQLite unavailable");
    expect(mobileAccess.isClosed(scope)).toBe(true);
    expect(sqlite.has(cacheKey)).toBe(true);

    errors.remove = "";
    await authorizeMobileEnvironment(scope);
    expect(mobileAccess.isClosed(scope)).toBe(false);
    expect(sqlite.has(cacheKey)).toBe(false);
  } finally {
    errors.remove = "";
  }

  // Verify the same fail-closed guarantee for service-level wipe (sign-out / delete account).
  const sibling = { origin, environmentId: "mac-retry" };
  await cache.save(sibling.environmentId, sampleInbox(sibling.environmentId, "Service cached"));
  const siblingKey = inboxSnapshotStorageKey(sibling);
  errors.remove = siblingKey;
  try {
    await clearMobileService(origin);
    expect(mobileAccess.isClosed(sibling)).toBe(true);
    await expect(authorizeMobileService(origin)).rejects.toThrow("SQLite unavailable");
    expect(mobileAccess.isClosed(sibling)).toBe(true);
    expect(sqlite.has(siblingKey)).toBe(true);

    errors.remove = "";
    await authorizeMobileService(origin);
    expect(mobileAccess.isClosed(sibling)).toBe(false);
    expect(sqlite.has(siblingKey)).toBe(false);
  } finally {
    errors.remove = "";
  }
});

it("synchronously clears terminal, chat, and bot drafts on Environment revocation and Service sign-out, and erases the stored message box and Chat drafts and send history (SIGO-613, SIGO-716)", async () => {
  terminalDrafts.clearAll();
  botDrafts.clearAll();
  const originA = "https://drafts-a.test";
  const originB = "https://drafts-b.test";
  const victim = { origin: originA, environmentId: "vps-revoked" };
  const sibling = { origin: originA, environmentId: "mac-trusted" };
  const otherService = { origin: originB, environmentId: "vps-revoked" };
  const victimTarget = {
    serviceOrigin: originA,
    environmentId: victim.environmentId,
    reference: { environmentId: victim.environmentId, coreId: "core-1", terminalId: "t1" },
  };
  const siblingTarget = {
    serviceOrigin: originA,
    environmentId: sibling.environmentId,
    reference: { environmentId: sibling.environmentId, coreId: "core-1", terminalId: "t1" },
  };
  const otherServiceTarget = {
    serviceOrigin: originB,
    environmentId: otherService.environmentId,
    reference: { environmentId: otherService.environmentId, coreId: "core-1", terminalId: "t1" },
  };
  const victimBot = { serviceOrigin: originA, environmentId: victim.environmentId, botId: "bot-1" };
  const siblingBot = {
    serviceOrigin: originA,
    environmentId: sibling.environmentId,
    botId: "bot-2",
  };
  const otherServiceBot = {
    serviceOrigin: originB,
    environmentId: otherService.environmentId,
    botId: "bot-1",
  };

  try {
    const sqliteBefore = new Map(sqlite);
    const secureBefore = new Map(storage);
    terminalDrafts.set(victimTarget, "terminal", "revoked terminal secret");
    terminalDrafts.set(victimTarget, "chat", "revoked chat secret");
    terminalDrafts.set(siblingTarget, "terminal", "sibling terminal draft");
    terminalDrafts.set(siblingTarget, "chat", "sibling chat draft");
    terminalDrafts.set(otherServiceTarget, "terminal", "other service draft");
    botDrafts.set(victimBot, "revoked bot secret");
    botDrafts.set(siblingBot, "sibling bot draft");
    botDrafts.set(otherServiceBot, "other service bot draft");
    terminalHistory.record(victimTarget, "revoked send");
    terminalHistory.record(siblingTarget, "sibling send");
    terminalHistory.record(otherServiceTarget, "other service send");

    // Only the terminal view's message box and Chat view drafts and send history reach SQLite; Bot drafts stay in
    // memory and SecureStore receives nothing.
    const stored = () =>
      [...sqlite.entries()]
        .filter(([key]) => !sqliteBefore.has(key) && !key.startsWith("sigo.access-fence."))
        .map(([, value]) => value);
    expect(stored().toSorted()).toEqual(
      [
        "revoked terminal secret",
        "revoked chat secret",
        "sibling terminal draft",
        "sibling chat draft",
        "other service draft",
        JSON.stringify(["revoked send"]),
        JSON.stringify(["sibling send"]),
        JSON.stringify(["other service send"]),
      ].toSorted(),
    );
    expect([...storage.entries()]).toEqual([...secureBefore.entries()]);

    // Single-environment revocation clears only that environment's drafts synchronously.
    const envCleanup = clearMobileEnvironment(
      mobileAccess.lease(victim),
      new AccessRefused("device_revoked"),
    );
    expect(terminalDrafts.get(victimTarget, "terminal")).toBe("");
    expect(terminalDrafts.get(victimTarget, "chat")).toBe("");
    expect(terminalDrafts.get(siblingTarget, "terminal")).toBe("sibling terminal draft");
    expect(terminalDrafts.get(siblingTarget, "chat")).toBe("sibling chat draft");
    expect(terminalDrafts.get(otherServiceTarget, "terminal")).toBe("other service draft");
    expect(botDrafts.get(victimBot)).toBe("");
    expect(botDrafts.get(siblingBot)).toBe("sibling bot draft");
    expect(botDrafts.get(otherServiceBot)).toBe("other service bot draft");
    await envCleanup;
    expect(stored().toSorted()).toEqual(
      [
        "sibling terminal draft",
        "sibling chat draft",
        "other service draft",
        JSON.stringify(["sibling send"]),
        JSON.stringify(["other service send"]),
      ].toSorted(),
    );
    expect(terminalHistory.entries(victimTarget)).toEqual([]);

    // Late writes to the closed environment are ignored fail-closed until re-authorized.
    terminalDrafts.set(victimTarget, "terminal", "late terminal write");
    terminalDrafts.set(victimTarget, "chat", "late chat write");
    botDrafts.set(victimBot, "late bot write");
    expect(terminalDrafts.get(victimTarget, "terminal")).toBe("");
    expect(terminalDrafts.get(victimTarget, "chat")).toBe("");
    expect(botDrafts.get(victimBot)).toBe("");

    await authorizeMobileEnvironment(victim);
    terminalDrafts.set(victimTarget, "terminal", "reauthorized draft");
    botDrafts.set(victimBot, "reauthorized bot draft");
    expect(terminalDrafts.get(victimTarget, "terminal")).toBe("reauthorized draft");
    expect(botDrafts.get(victimBot)).toBe("reauthorized bot draft");

    // Service sign-out clears every environment's drafts under originA synchronously without touching originB.
    const serviceCleanup = clearMobileService(originA);
    expect(terminalDrafts.get(victimTarget, "terminal")).toBe("");
    expect(terminalDrafts.get(siblingTarget, "terminal")).toBe("");
    expect(terminalDrafts.get(siblingTarget, "chat")).toBe("");
    expect(terminalDrafts.get(otherServiceTarget, "terminal")).toBe("other service draft");
    expect(botDrafts.get(victimBot)).toBe("");
    expect(botDrafts.get(siblingBot)).toBe("");
    expect(botDrafts.get(otherServiceBot)).toBe("other service bot draft");
    await serviceCleanup;
    expect(stored().toSorted()).toEqual(
      ["other service draft", JSON.stringify(["other service send"])].toSorted(),
    );

    // Late writes under the signed-out service are ignored fail-closed.
    terminalDrafts.set(siblingTarget, "chat", "late service write");
    botDrafts.set(siblingBot, "late service bot write");
    expect(terminalDrafts.get(siblingTarget, "chat")).toBe("");
    expect(botDrafts.get(siblingBot)).toBe("");

    await authorizeMobileService(originA);
    await clearMobileService(originB);
    expect(terminalDrafts.get(otherServiceTarget, "terminal")).toBe("");
    expect(botDrafts.get(otherServiceBot)).toBe("");
    await authorizeMobileService(originB);
    expect(stored()).toEqual([]);
  } finally {
    terminalDrafts.clearAll();
    botDrafts.clearAll();
  }
});

it("keeps leases, protected caches and snapshots if saving the replacement Account fails", async () => {
  const scope = { origin: "https://failed-replacement.test", environmentId: "studio" };
  const lease = mobileAccess.lease(scope);
  const cache = createTestQueryClient();
  const stop = bindMobileAccessQueries(cache);
  const sessionKey = accountQueryKeys.session(scope.origin);
  const inbox = createMobileInboxSnapshotCache(scope.origin);
  const snapshot = sampleInbox(scope.environmentId, "Previous Account");
  const snapshotKey = "A".repeat(43);
  const terminal = {
    serviceOrigin: scope.origin,
    environmentId: scope.environmentId,
    reference: { environmentId: scope.environmentId, coreId: "core-1", terminalId: "t1" },
  };
  bearers.set(scope.origin, "previous-session");
  terminalDrafts.set(terminal, "terminal", "Unsent work");
  await saveMobileSnapshotKey(lease, snapshotKey);
  await inbox.save(scope.environmentId, snapshot);
  const storedSnapshot = inbox.load(scope.environmentId);
  expect(storedSnapshot).toBeDefined();
  cache.setQueryData(sessionKey, "previous session");

  try {
    expect(() =>
      commitMobileServiceReplacement(scope.origin, "new-session", () => {
        throw new Error("Could not save the Account session.");
      }),
    ).toThrow("Could not save the Account session.");
    restoreMobileAccessFences();
    expect(lease.signal.aborted).toBe(false);
    expect(await loadMobileSnapshotKey(lease)).toBe(snapshotKey);
    expect(inbox.load(scope.environmentId)).toEqual(storedSnapshot);
    expect(cache.getQueryData(sessionKey)).toBe("previous session");
    expect(terminalDrafts.get(terminal, "terminal")).toBe("Unsent work");
  } finally {
    terminalDrafts.clear(terminal, "terminal");
    stop();
    cache.clear();
  }
});

it("fences a committed replacement until snapshot erasure succeeds", async () => {
  const scope = { origin: "https://committed-replacement.test", environmentId: "studio" };
  const lease = mobileAccess.lease(scope);
  const inbox = createMobileInboxSnapshotCache(scope.origin);
  const snapshot = sampleInbox(scope.environmentId, "Previous Account");
  await inbox.save(scope.environmentId, snapshot);
  errors.remove = inboxSnapshotStorageKey(scope);
  const finish = commitMobileServiceReplacement(scope.origin, "new-session", () => {
    expect(lease.signal.aborted).toBe(false);
    bearers.set(scope.origin, "new-session");
  });

  try {
    expect(lease.signal.aborted).toBe(true);
    expect(inbox.load(scope.environmentId)).toBeUndefined();
    await expect(finish()).rejects.toThrow("SQLite unavailable");
    expect(mobileAccess.isClosed(scope)).toBe(true);
  } finally {
    errors.remove = "";
  }
  await finish();
  expect(mobileAccess.isClosed(scope)).toBe(false);
  expect(inbox.load(scope.environmentId)).toBeUndefined();
});

it("lets a real Service closure supersede a replacement waiting for storage", async () => {
  const origin = "https://superseded-replacement.test";
  const scope = { origin, environmentId: "studio" };
  const lease = mobileAccess.lease(scope);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const write = mobileAccess.run(lease, async () => {
    started.resolve();
    await release.promise;
  });
  await started.promise;

  const finish = commitMobileServiceReplacement(origin, "new-session", () => {
    bearers.set(origin, "new-session");
  });
  const completion = finish();
  const signedOut = clearMobileService(origin);
  release.resolve();
  await expect(completion).rejects.toMatchObject({ name: "ServiceReplacementInterrupted" });
  await Promise.all([write, signedOut]);
  expect(mobileAccess.isClosed(scope)).toBe(true);
  await expect(finish()).rejects.toMatchObject({ name: "ServiceReplacementInterrupted" });
});

it.each(["previous-session", "new-session"])(
  "replays a staged Service fence on launch only for the committed credential (%s)",
  async (bearer) => {
    const scope = { origin: `https://restore-${bearer}.test`, environmentId: "studio" };
    const lease = mobileAccess.lease(scope);
    const inbox = createMobileInboxSnapshotCache(scope.origin);
    const fence = `sigo.access-fence.service.${encodeURIComponent(scope.origin)}`;
    const replacement = createHash("sha256").update("new-session").digest("hex");
    // Simulate a process exit between writing the journal and finishing local cleanup.
    await inbox.save(scope.environmentId, sampleInbox(scope.environmentId, "Previous Account"));
    sqlite.set(fence, JSON.stringify({ kind: "service", origin: scope.origin, replacement }));
    bearers.set(scope.origin, bearer);
    try {
      const committed = bearer === "new-session";
      restoreMobileAccessFences();
      expect(lease.signal.aborted).toBe(committed);
      expect(inbox.load(scope.environmentId) === undefined).toBe(committed);
      await vi.waitFor(() => expect(mobileAccess.isClosed(scope)).toBe(false));
      expect(inbox.load(scope.environmentId) === undefined).toBe(committed);
    } finally {
      sqlite.delete(fence);
    }
  },
);
