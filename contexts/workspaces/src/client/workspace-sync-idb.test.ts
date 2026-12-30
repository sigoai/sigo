import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";

import { WORKSPACE_SYNC_CONTRACT_VERSION } from "../contract/sync-contract-version.ts";
import {
  createIndexedDbWorkspaceStorage,
  deleteWorkspaceSyncReplica,
  workspaceSyncDbName,
} from "./workspace-sync-idb.ts";

describe("createIndexedDbWorkspaceStorage", () => {
  it("persists snapshots, deltas, seq cursor, and outbox entries across reopen and deletes cleanly on clear()", async () => {
    const idb = new IDBFactory();
    const dbName = workspaceSyncDbName("https://api.test", "ws-1");

    const store1 = createIndexedDbWorkspaceStorage({
      workspaceId: "ws-1",
      serviceOrigin: "https://api.test",
      indexedDB: idb,
    });

    expect(await store1.loadInitialState()).toBeNull();

    await store1.saveSnapshot({
      seq: 5,
      workspaceKey: "PAY",
      role: "owner",
      collections: {
        tasks: [
          { id: "t-1", number: 1, title: "First" },
          { id: "t-2", number: 2, title: "Second" },
        ],
      },
    });

    await store1.saveDelta({
      seq: 6,
      partition: null,
      change: {
        seq: 6,
        collection: "tasks",
        op: "upsert",
        entityId: "t-3",
        payload: { id: "t-3", number: 3, title: "Third" },
        actorAccountId: "alice",
        createdAt: 1_700_000_000_000,
      },
    });
    await store1.saveDelta({
      seq: 7,
      partition: null,
      change: {
        seq: 7,
        collection: "tasks",
        op: "delete",
        entityId: "t-2",
        payload: null,
        actorAccountId: "alice",
        createdAt: 1_700_000_000_001,
      },
    });

    await store1.outboxStorage.set("tx:mut-1", JSON.stringify({ id: "mut-1" }));
    expect(await store1.outboxStorage.keys()).toEqual(["tx:mut-1"]);
    expect(await store1.outboxStorage.get("tx:mut-1")).toBe(JSON.stringify({ id: "mut-1" }));
    store1.close();

    // Reopen fresh instance against the same IndexedDB (simulated app restart).
    const store2 = createIndexedDbWorkspaceStorage({
      workspaceId: "ws-1",
      serviceOrigin: "https://api.test",
      indexedDB: idb,
    });
    const loaded = await store2.loadInitialState();
    expect(loaded).toEqual({
      snapshotCollections: ["tasks"],
      seq: 7,
      workspaceKey: "PAY",
      role: "owner",
      collections: {
        tasks: [
          { id: "t-1", number: 1, title: "First" },
          { id: "t-3", number: 3, title: "Third" },
        ],
      },
    });
    expect(await store2.outboxStorage.get("tx:mut-1")).toBe(JSON.stringify({ id: "mut-1" }));

    // Clear purges replica, metadata, outbox, and deletes the database.
    await store2.clear();
    expect(await store2.loadInitialState()).toBeNull();
    expect(await store2.outboxStorage.keys()).toEqual([]);
    store2.close();

    // Explicit delete helper also removes the DB cleanly.
    await deleteWorkspaceSyncReplica({
      workspaceId: "ws-1",
      serviceOrigin: "https://api.test",
      indexedDB: idb,
    });
    expect(dbName).toBe(
      `sigo-workspace-sync:v${String(WORKSPACE_SYNC_CONTRACT_VERSION)}:https%3A%2F%2Fapi.test:ws-1`,
    );
  });

  it("serializes multi-tab leader lease acquisition and handover atomically", async () => {
    const idb = new IDBFactory();
    let now = 1_700_000_000_000;
    const storeA = createIndexedDbWorkspaceStorage({
      workspaceId: "ws-lease",
      serviceOrigin: "https://api.test",
      indexedDB: idb,
      now: () => now,
    });
    const storeB = createIndexedDbWorkspaceStorage({
      workspaceId: "ws-lease",
      serviceOrigin: "https://api.test",
      indexedDB: idb,
      now: () => now,
    });

    try {
      const [wonA, wonB] = await Promise.all([
        storeA.tryAcquireLeader("tab-a", 5_000),
        storeB.tryAcquireLeader("tab-b", 5_000),
      ]);
      expect(wonA !== wonB).toBe(true);
      const leaderStore = wonA ? storeA : storeB;
      const leaderId = wonA ? "tab-a" : "tab-b";
      const followerStore = wonA ? storeB : storeA;
      const followerId = wonA ? "tab-b" : "tab-a";

      // Follower cannot steal an active lease.
      expect(await followerStore.tryAcquireLeader(followerId, 5_000)).toBe(false);

      // Releasing lets follower acquire immediately.
      await leaderStore.releaseLeader(leaderId);
      expect(await followerStore.tryAcquireLeader(followerId, 5_000)).toBe(true);

      // Lease expiry lets the other tab take over after crash.
      now += 6_000;
      expect(await leaderStore.tryAcquireLeader(leaderId, 5_000)).toBe(true);
    } finally {
      storeA.close();
      storeB.close();
    }
  });
});

it("prevents an old replica handle from recreating a database after external deletion", async () => {
  const indexedDB = new IDBFactory();
  const options = { serviceOrigin: "https://api.test", workspaceId: "ws-revoked", indexedDB };
  const replica = createIndexedDbWorkspaceStorage(options);
  try {
    await replica.saveSnapshot({ seq: 1, workspaceKey: "OLD", collections: {} });
    replica.close();
    expect((await replica.loadInitialState())?.workspaceKey).toBe("OLD");

    await deleteWorkspaceSyncReplica(options);

    await expect(replica.saveMetadata({ workspaceKey: "OLD", role: "owner" })).rejects.toThrow(
      "The sync replica was removed.",
    );
    expect(await indexedDB.databases()).toEqual([]);

    const replacement = createIndexedDbWorkspaceStorage(options);
    try {
      await expect(replacement.loadInitialState()).resolves.toBeNull();
      await replacement.saveSnapshot({ seq: 1, workspaceKey: "NEW", collections: {} });
      await replica.clear();
      expect((await replacement.loadInitialState())?.workspaceKey).toBe("NEW");
    } finally {
      replacement.close();
    }
  } finally {
    replica.close();
  }
});

it.each([40, 92, 103])(
  "fences a stale tab at seq %i across a crash during recovery",
  async (seq) => {
    const options = {
      workspaceId: "workspace",
      serviceOrigin: "https://api.test",
      indexedDB: new IDBFactory(),
    };
    const stale = createIndexedDbWorkspaceStorage(options);
    const snapshot = { seq, workspaceKey: "PAY", collections: { tasks: [{ id: "old" }] } };
    await stale.saveSnapshot(snapshot);
    const leader = createIndexedDbWorkspaceStorage(options);
    await leader.advanceGeneration(2);
    leader.close();
    const restarted = createIndexedDbWorkspaceStorage(options);
    expect(await restarted.loadInitialState()).toBeNull();
    expect(await restarted.readGeneration()).toBe(2);
    await restarted.advanceGeneration(2);
    await restarted.saveSnapshot({
      ...snapshot,
      seq: 70,
      collections: { tasks: [{ id: "restored" }] },
    });
    await expect(stale.saveSnapshot(snapshot)).rejects.toThrow("The Workspace changed");
    await expect(stale.outboxStorage.set("delayed", "write")).rejects.toThrow(
      "The Workspace changed",
    );
    await restarted.saveDelta({
      seq: 92,
      partition: null,
      change: {
        seq: 92,
        collection: "tasks",
        entityId: "new",
        op: "upsert",
        payload: { id: "new" },
        createdAt: 1,
        actorAccountId: null,
      },
    });
    expect(await restarted.loadInitialState()).toMatchObject({
      seq: 92,
      collections: { tasks: [{ id: "restored" }, { id: "new" }] },
    });
    stale.close();
    restarted.close();
  },
);
