import "fake-indexeddb/auto";
import {
  createSigoQueryClient,
  queryKeys,
  remoteAccessStorageKey,
  remoteEnvironmentKey,
} from "@sigo/state/react";
import { openSyncSession, syncDbName } from "@sigo/sync-client";
import { workspaceSyncDbName } from "@sigo/workspaces/client";
import { workspaceMemberSchema } from "@sigo/workspaces/contract";
import { renderHook } from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, test, vi } from "vitest";

import { RemoteAccessRefused } from "../environment/remote-refusal.ts";
import { readPaletteMemory, recordPaletteVisit } from "../preferences/palette-memory-storage.ts";
import { taskCommentDrafts } from "../tasks/task-comment-drafts.ts";
import { useKnownMembers, writeKnownMembers } from "../workspaces/known-members.ts";
import {
  authorizeWebEnvironment,
  authorizeWebService,
  bindWebAccessQueries,
  canUseWebLease,
  clearWebEnvironment,
  clearWebService,
  getWebAccessLease,
  loadSnapshotKey,
  restoreWebAccessFences,
  saveSnapshotKey,
  subscribeWebAccessChanges,
  eraseWorkspaceTaskStorage,
  webAccess,
} from "./access-scopes.ts";
import { reopenListedComputers } from "./reopen-listed-computers.ts";

const reset = vi.hoisted(() => vi.fn());
vi.mock("@sigo/bots/headless", () => ({ botCleanup: { resetEnvironment: reset } }));

afterEach(() => reset.mockClear());

test("retires the old environment after a queued close overtakes the current open fence", async () => {
  const target = { origin: "https://queued.example", environmentId: "same:computer" };
  const neighbor = { origin: "https://queued.example:8443", environmentId: target.environmentId };
  const old = getWebAccessLease(target);
  const sibling = getWebAccessLease(neighbor);
  const oldProjection = vi.fn();
  webAccess.track(old, oldProjection);
  const store = createSigoQueryClient();
  const victimKey = queryKeys.environment(remoteEnvironmentKey(target), "finished-terminal-screen");
  const peerKey = queryKeys.environment(remoteEnvironmentKey(neighbor), "worktree-catalog");
  store.setQueryData(victimKey, "Retired terminal output");
  store.setQueryData(peerKey, "Another Service");
  const unbind = bindWebAccessQueries(store);
  const stop = restoreWebAccessFences();
  try {
    const stamp = "sigo:environment-fence:" + remoteAccessStorageKey(target);
    const durable = "sigo:snapshot-key-v2:" + remoteAccessStorageKey(target);
    const freshKey = "B".repeat(43);
    localStorage.setItem(stamp, "open:restored");
    localStorage.setItem(durable, freshKey);
    expect(canUseWebLease(old)).toBe(false);
    await expect(saveSnapshotKey(old, "Z".repeat(43))).resolves.toBeUndefined();

    window.dispatchEvent(new StorageEvent("storage", { key: stamp, newValue: "closed:queued" }));

    expect(old.signal.aborted).toBe(true);
    expect(oldProjection).toHaveBeenCalledOnce();
    expect(store.getQueryData(victimKey)).toBeUndefined();
    expect(reset).toHaveBeenCalledWith(store, remoteEnvironmentKey(target));
    expect(store.getQueryData(peerKey)).toBe("Another Service");
    expect(canUseWebLease(sibling)).toBe(true);

    const fresh = getWebAccessLease(target);
    expect(canUseWebLease(fresh)).toBe(true);
    expect(loadSnapshotKey(fresh)).toBe(freshKey);
    store.setQueryData(victimKey, "Newly authorized output");
    window.dispatchEvent(new StorageEvent("storage", { key: stamp, newValue: "closed:queued" }));
    expect(store.getQueryData(victimKey)).toBe("Newly authorized output");
    expect(loadSnapshotKey(fresh)).toBe(freshKey);
  } finally {
    stop();
    unbind();
    store.clear();
  }
});

test("revokes an exact legacy alias and preserves a scoped key for the same ID on another Service", async () => {
  const scope = { origin: "https://legacy.example", environmentId: "same" };
  const old = getWebAccessLease(scope);
  const peer = getWebAccessLease({ ...scope, origin: "https://peer.example" });
  localStorage.setItem("sigo:snapshot-key:same", "A".repeat(43));
  localStorage.setItem("sigo:snapshot-key:unrelated", "B".repeat(43));
  expect(loadSnapshotKey(old)).toBeUndefined();
  expect(loadSnapshotKey(peer)).toBeUndefined();
  await saveSnapshotKey(old, "C".repeat(43));
  await saveSnapshotKey(peer, "D".repeat(43));

  const client = createSigoQueryClient();
  const unbind = bindWebAccessQueries(client);
  const keys = ["worktree-catalog", "finished-terminal-screen"].map(
    (kind) =>
      [
        queryKeys.environment(remoteEnvironmentKey(scope), kind),
        queryKeys.environment(remoteEnvironmentKey(peer.scope), kind),
      ] as const,
  );
  try {
    for (const [one, two] of keys) {
      client.setQueryData(one, true);
      client.setQueryData(two, true);
    }
    await clearWebEnvironment(old);
    for (const [one, two] of keys) {
      expect(client.getQueryData(one)).toBeUndefined();
      expect(client.getQueryData(two)).toBe(true);
    }
    expect(localStorage.getItem("sigo:snapshot-key:same")).toBeNull();
    expect(localStorage.getItem("sigo:snapshot-key:unrelated")).toBe("B".repeat(43));
    expect(loadSnapshotKey(peer)).toBe("D".repeat(43));
  } finally {
    unbind();
    client.clear();
  }
});

test("drops an old Service cache without an Environment lease and consumes its new epoch once", () => {
  const origin = "https://directory-only.example";
  const client = createSigoQueryClient();
  const currentAccount = queryKeys.service(origin, "accounts", "session");
  const currentCatalog = queryKeys.service(origin, "accounts", "environments");
  const sibling = queryKeys.service("https://directory-only.example:444", "accounts", "session");
  const stamp = "sigo:service-fence:" + encodeURIComponent(origin);
  client.setQueryData(currentAccount, { name: "Old Account" });
  client.setQueryData(currentCatalog, ["Previous Computer"]);
  client.setQueryData(sibling, { name: "Other Service" });
  const unbind = bindWebAccessQueries(client);
  const stop = restoreWebAccessFences();
  try {
    localStorage.setItem(stamp, "open:restored");
    window.dispatchEvent(new StorageEvent("storage", { key: stamp, newValue: "closed:queued" }));
    expect(client.getQueryData(currentAccount)).toBeUndefined();
    expect(client.getQueryData(currentCatalog)).toBeUndefined();
    expect(client.getQueryData(sibling)).toEqual({ name: "Other Service" });

    client.setQueryData(currentAccount, { name: "New Account" });
    window.dispatchEvent(new StorageEvent("storage", { key: stamp, newValue: "open:restored" }));
    expect(client.getQueryData(currentAccount)).toEqual({ name: "New Account" });
  } finally {
    stop();
    unbind();
    client.clear();
  }
});

test("composes context cleanup participants for Environment revokes and Service clears", async () => {
  const scope = { origin: "https://participants.example", environmentId: "cloud_a" };
  const client = createSigoQueryClient();
  const status = queryKeys.service(scope.origin, "cloud", "status", scope.environmentId);
  const siblingStatus = queryKeys.service(scope.origin, "cloud", "status", "cloud_b");
  const session = queryKeys.service(scope.origin, "accounts", "session");
  client.setQueryData(status, { state: "running" });
  client.setQueryData(siblingStatus, { state: "running" });
  client.setQueryData(session, { name: "Current Account" });
  const unbind = bindWebAccessQueries(client);
  try {
    await clearWebEnvironment(getWebAccessLease(scope));
    expect(client.getQueryData(status)).toBeUndefined();
    expect(client.getQueryData(siblingStatus)).toEqual({ state: "running" });
    expect(client.getQueryData(session)).toEqual({ name: "Current Account" });

    await clearWebService(scope.origin);
    expect(client.getQueryCache().find({ queryKey: session, exact: true })).toBeDefined();
    expect(client.getQueryData(session)).toBeNull();
    expect(client.getQueryData(siblingStatus)).toBeUndefined();
  } finally {
    unbind();
    client.clear();
  }
});

test("fences this tab when another tab closes an Environment and reopens it on authorization", async () => {
  const scope = { origin: "https://cross-tab.example", environmentId: "computer" };
  const stamp = "sigo:environment-fence:" + remoteAccessStorageKey(scope);
  const durable = "sigo:snapshot-key-v2:" + remoteAccessStorageKey(scope);
  const lease = getWebAccessLease(scope);
  await saveSnapshotKey(lease, "A".repeat(43));
  const stop = restoreWebAccessFences();
  try {
    localStorage.setItem(stamp, "closed:other-tab:device_revoked");
    window.dispatchEvent(
      new StorageEvent("storage", { key: stamp, newValue: "closed:other-tab:device_revoked" }),
    );
    expect(lease.signal.aborted).toBe(true);
    expect(canUseWebLease(getWebAccessLease(scope))).toBe(false);
    await vi.waitFor(() => expect(localStorage.getItem(durable)).toBeNull());

    await authorizeWebEnvironment(scope);
    expect(localStorage.getItem(stamp)).toMatch(/^open:/);
    expect(canUseWebLease(getWebAccessLease(scope))).toBe(true);
  } finally {
    stop();
  }
});

test("notifies access subscribers once per authorize and once per cross-tab reopen", async () => {
  const scope = { origin: "https://notify.example", environmentId: "computer" };
  const stamp = "sigo:environment-fence:" + remoteAccessStorageKey(scope);
  const listener = vi.fn();
  const unsubscribe = subscribeWebAccessChanges(listener);
  const stop = restoreWebAccessFences();
  try {
    await clearWebEnvironment(getWebAccessLease(scope));
    listener.mockClear();
    await authorizeWebEnvironment(scope);
    await Promise.resolve();
    expect(listener).toHaveBeenCalledOnce();

    await clearWebEnvironment(getWebAccessLease(scope));
    listener.mockClear();
    const reopened = `open:${crypto.randomUUID()}`;
    localStorage.setItem(stamp, reopened);
    window.dispatchEvent(new StorageEvent("storage", { key: stamp, newValue: reopened }));
    await vi.waitFor(() => expect(webAccess.isClosed(scope)).toBe(false));
    await Promise.resolve();
    expect(listener).toHaveBeenCalledOnce();
  } finally {
    stop();
    unsubscribe();
  }
});

test("revocation, membership removal, and sign-out erase the affected Palette memory (SIGO-738)", async () => {
  const origin = "https://palette.example";
  const account = { origin, accountId: "acct" };
  const space = (environmentId: string) =>
    ({ kind: "space", environmentId, coreId: "c", spaceId: "sp" }) as const;
  recordPaletteVisit(account, space("env_kept"), 1);
  recordPaletteVisit(account, space("env_revoked"), 2);
  recordPaletteVisit(account, { kind: "task", workspaceId: "ws_left", taskId: "t" }, 3);
  const owners = () => readPaletteMemory(account).visits.map(({ owner }) => owner);

  await clearWebEnvironment(getWebAccessLease({ origin, environmentId: "env_revoked" }));
  expect(owners()).toEqual(["workspace:ws_left", "environment:env_kept"]);

  await eraseWorkspaceTaskStorage(origin, "ws_left");
  expect(owners()).toEqual(["environment:env_kept"]);

  await clearWebService(origin);
  expect(owners()).toEqual([]);
});

test("known members go with the Workspace that was left, and all of them on sign-out", async () => {
  const origin = "https://members.example";
  const mei = {
    accountId: "mei",
    name: "Mei",
    role: "member",
    via: "link",
    joinedAt: 1,
    you: false,
  };
  const known = (workspaceId: string) => {
    const nothing = { data: undefined };
    return renderHook(() => useKnownMembers({ origin }, workspaceId, nothing)).result.current;
  };
  for (const id of ["ws", "ws:2", "ws_kept"])
    writeKnownMembers(origin, id, [workspaceMemberSchema.parse(mei)]);
  expect(known("ws")).toEqual([mei]);

  await eraseWorkspaceTaskStorage(origin, "ws");
  expect(known("ws")).toEqual([]);
  expect([known("ws:2"), known("ws_kept")]).toEqual([[mei], [mei]]);

  await clearWebService(origin);
  expect([known("ws:2"), known("ws_kept")]).toEqual([[], []]);
});

test("comment drafts go with the Workspace that was left, and all of them on sign-out", async () => {
  const origin = "https://drafts.example";
  const draftsOf = (workspaceId: string, serviceOrigin = origin) =>
    taskCommentDrafts({ serviceOrigin, workspaceId, accountId: "acct" });
  const left = draftsOf("ws_left");
  const kept = draftsOf("ws_kept");
  const elsewhere = draftsOf("ws_left", "https://elsewhere.example");
  for (const drafts of [left, kept, elsewhere]) drafts.write("task:t", "t", "Half a thought");
  const stored = () =>
    Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)).filter(
      (key) => key?.startsWith("sigo:task-comment-drafts:"),
    ).length;
  expect(stored()).toBe(3);

  await eraseWorkspaceTaskStorage(origin, "ws_left");
  expect(left.getState()).toEqual({});
  expect(kept.getState()["task:t"]?.text).toBe("Half a thought");
  expect(stored()).toBe(2);

  await clearWebService(origin);
  expect(kept.getState()).toEqual({});
  expect(elsewhere.getState()["task:t"]?.text).toBe("Half a thought");
  expect(stored()).toBe(1);
});

test("sign-out erases Workspace replicas of every contract version without enumeration", async () => {
  const signedOut = "https://signed-out-workspace.example";
  const open = "https://open-workspace.example";
  const factory = new IDBFactory();
  vi.stubGlobal("indexedDB", factory);
  try {
    const list = factory.databases.bind(factory);
    Object.defineProperty(factory, "databases", { value: undefined });
    const names = [
      workspaceSyncDbName(signedOut, "one", "alice"),
      workspaceSyncDbName(signedOut, "two", "bob"),
      workspaceSyncDbName(open, "one", "alice"),
      `sigo-workspace-sync:v1:${encodeURIComponent(signedOut)}:one`,
    ];
    for (const dbName of names) {
      const session = openSyncSession({
        scope: { serviceOrigin: signedOut, accountId: "alice", kind: "workspace", id: "one" },
        replica: { dbName },
        collections: [],
        autoReconnect: false,
        broadcastChannel: null,
        transport: {
          connect: () => Promise.reject(new Error("Offline")),
          createHttpClient: () => {
            throw new Error("Offline");
          },
          decodeEvent: () => undefined,
        },
      });
      await session.localReady;
      session.close();
    }
    await clearWebService(signedOut);
    const remaining = (await list()).map(({ name }) => name);
    expect(remaining.filter((name) => name?.startsWith("sigo-workspace-sync:"))).toEqual([
      workspaceSyncDbName(open, "one", "alice"),
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("sign-out erases Workspace and Account replicas and preserves a different Service", async () => {
  const serviceOrigin = "https://signed-out.example";
  const otherOrigin = "https://open.example";
  const workspace = { serviceOrigin, accountId: "alice", kind: "workspace", id: "one" };
  const personal = { ...workspace, kind: "personal" };
  const otherAccount = { ...workspace, accountId: "bob" };
  const otherService = { ...workspace, serviceOrigin: otherOrigin };
  const scopes = [workspace, personal, otherAccount, otherService];
  const factory = new IDBFactory();
  vi.stubGlobal("indexedDB", factory);
  try {
    // Simulate browsers that can open IndexedDB but cannot enumerate databases.
    const list = factory.databases.bind(factory);
    Object.defineProperty(factory, "databases", { value: undefined });
    for (const scope of scopes) {
      const session = openSyncSession({
        scope,
        collections: [],
        autoReconnect: false,
        broadcastChannel: null,
        transport: {
          connect: () => Promise.reject(new Error("Offline")),
          createHttpClient: () => {
            throw new Error("Offline");
          },
          decodeEvent: () => undefined,
        },
      });
      await session.localReady;
      session.close();
    }

    const replicaNames = async () =>
      (await list())
        .flatMap(({ name }) => (name?.startsWith("sigo-sync:v1:") ? [name] : []))
        .sort((a, b) => a.localeCompare(b));
    expect(await replicaNames()).toEqual(scopes.map(syncDbName).sort((a, b) => a.localeCompare(b)));
    await clearWebService(serviceOrigin);
    expect(await replicaNames()).toEqual([syncDbName(otherService)]);

    await authorizeWebService(serviceOrigin);
    expect(await replicaNames()).toEqual([syncDbName(otherService)]);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("a computer that the account lists again is asked again, unless its device was refused", async () => {
  const origin = "https://relinked.example";
  const scope = (environmentId: string, at = origin) => ({ origin: at, environmentId });
  const elsewhere = scope("back", "https://relinked.example:8443");
  const refusals = [
    [scope("broken"), "not_in_account"],
    [scope("back"), "not_in_account"],
    [scope("away"), "not_in_account"],
    [elsewhere, "not_in_account"],
    [scope("revoked"), "device_revoked"],
    [scope("denied"), "approval_denied"],
  ] as const;
  const usable = () =>
    refusals.filter(([at]) => canUseWebLease(getWebAccessLease(at))).map(([at]) => at);
  // One computer whose local data cannot be erased does not hold up the others.
  const broken = "sigo:snapshot-key-v2:" + remoteAccessStorageKey(scope("broken"));
  localStorage.setItem(broken, "A".repeat(43));
  const remove = localStorage.removeItem.bind(localStorage);
  const failing = vi.spyOn(localStorage, "removeItem").mockImplementation((key) => {
    if (key === broken) throw new Error("Storage failed.");
    remove(key);
  });
  const stop = restoreWebAccessFences();
  for (const [at, reason] of refusals)
    await clearWebEnvironment(getWebAccessLease(at), new RemoteAccessRefused(reason));
  await clearWebEnvironment(getWebAccessLease(scope("closed")));
  try {
    expect(usable()).toEqual([]);
    await reopenListedComputers(origin, ["broken", "back", "revoked", "denied", "closed"]);
    expect(usable()).toEqual([scope("back")]);
    expect(canUseWebLease(getWebAccessLease(scope("closed")))).toBe(false);
  } finally {
    failing.mockRestore();
    localStorage.removeItem(broken);
    stop();
  }
});
