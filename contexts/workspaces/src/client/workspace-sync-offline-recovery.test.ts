import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";

import { WORKSPACE_CHANGE_LOG_RETENTION_MS } from "../sync-contract.ts";
import { createTestHarness, itemsDescriptor } from "./testing/workspace-sync-harness.ts";
import { openWorkspaceSyncSession, type WorkspaceSyncProgress } from "./workspace-sync-client.ts";
import { createIndexedDbWorkspaceStorage } from "./workspace-sync-idb.ts";

describe("WorkspaceSyncClient snapshot, multi-tab, and revocation recovery", () => {
  it("shows the rows of a streamed snapshot as they arrive, with progress, when cursor exceeds 30d retention", async () => {
    const harness = createTestHarness({ snapshotChunkSize: 1 });
    const idb = new IDBFactory();
    try {
      await harness.kernel.applyRosterSnapshot(
        {
          workspaceId: "ws-snap",
          workspaceKey: "SNP",
          rosterVersion: 1,
          deletedAt: null,
          members: [{ accountId: "alice", role: "owner" }],
        },
        { init: true },
      );

      // Initial sync at seq = 1.
      await harness.kernel.executeMutation({
        accountId: "alice",
        mutationId: "seed-1",
        type: "items.create",
        payload: { id: "closed-1", title: "Closed 1", closed: true },
      });

      const session1 = openWorkspaceSyncSession({
        workspaceId: "ws-snap",
        serviceOrigin: "https://api.test",
        getToken: () => "tok-alice",
        collections: [itemsDescriptor],
        indexedDB: idb,
        broadcastChannel: null,
        connectWebSocket: harness.connectAs("alice"),
        fetch: harness.fetchAs("alice"),
      });
      await session1.ready;
      expect(session1.getSeq()).toBe(1);
      session1.close();

      // Add open items and advance past 30d retention window + fire alarm so seq=1 is outside window.
      await harness.kernel.executeMutation({
        accountId: "alice",
        mutationId: "seed-2",
        type: "items.create",
        payload: { id: "open-1", title: "Open 1", closed: false },
      });
      await harness.kernel.executeMutation({
        accountId: "alice",
        mutationId: "seed-3",
        type: "items.create",
        payload: { id: "open-2", title: "Open 2", closed: false },
      });
      harness.advanceTime(WORKSPACE_CHANGE_LOG_RETENTION_MS + 1_000);
      await harness.kernel.onAlarm();

      // Reopen with the stale cursor seq=1: the client asks for a whole snapshot by itself.
      const progressEvents: WorkspaceSyncProgress[] = [];
      const shownAtSecondRow: string[] = [];
      const session2 = openWorkspaceSyncSession({
        workspaceId: "ws-snap",
        serviceOrigin: "https://api.test",
        getToken: () => "tok-alice",
        collections: [itemsDescriptor],
        indexedDB: idb,
        broadcastChannel: null,
        onProgress: (progress) => {
          progressEvents.push(progress);
          if (progress.loaded === 2) {
            const col = session2.getCollection(itemsDescriptor);
            shownAtSecondRow.push(...col.list().map((i) => i.id));
          }
        },
        connectWebSocket: harness.connectAs("alice"),
        fetch: harness.fetchAs("alice"),
      });
      try {
        await session2.ready;
        expect(session2.getSeq()).toBe(3);
        expect(progressEvents).toEqual([
          { loaded: 0, total: 3 },
          { loaded: 1, total: 3 },
          { loaded: 2, total: 3 },
          { loaded: 3, total: 3 },
        ]);
        expect(shownAtSecondRow).toEqual(["closed-1", "open-1"]);
        expect(
          session2
            .getCollection(itemsDescriptor)
            .list()
            .map((i) => i.id)
            .sort(),
        ).toEqual(["closed-1", "open-1", "open-2"]);
      } finally {
        session2.close();
      }
    } finally {
      harness.close();
    }
  });

  it("coordinates two tabs sharing one IndexedDB so both stay consistent and every outbox mutation is sent strictly once", async () => {
    const harness = createTestHarness();
    const sharedIdb = new IDBFactory();
    const dbName = `test-multitab-${crypto.randomUUID()}`;
    try {
      await harness.kernel.applyRosterSnapshot(
        {
          workspaceId: "ws-tabs",
          workspaceKey: "TAB",
          rosterVersion: 1,
          deletedAt: null,
          members: [{ accountId: "alice", role: "owner" }],
        },
        { init: true },
      );

      const tabA = openWorkspaceSyncSession({
        workspaceId: "ws-tabs",
        serviceOrigin: "https://api.test",
        getToken: () => "tok-alice",
        collections: [itemsDescriptor],
        indexedDB: sharedIdb,
        dbName,
        reconnectBaseDelayMs: 25,
        connectWebSocket: harness.connectAs("alice"),
        fetch: harness.fetchAs("alice"),
      });
      const tabB = openWorkspaceSyncSession({
        workspaceId: "ws-tabs",
        serviceOrigin: "https://api.test",
        getToken: () => "tok-alice",
        collections: [itemsDescriptor],
        indexedDB: sharedIdb,
        dbName,
        reconnectBaseDelayMs: 25,
        connectWebSocket: harness.connectAs("alice"),
        fetch: harness.fetchAs("alice"),
      });

      try {
        await Promise.all([tabA.ready, tabB.ready]);
        // Exactly one tab is the leader.
        expect(tabA.isLeader() !== tabB.isLeader()).toBe(true);

        // Go offline: Tab A queues mut-tab-a, Tab B queues mut-tab-b.
        harness.setOnline(false);
        await expect.poll(() => tabA.getStatus()).toBe("disconnected");
        await expect.poll(() => tabB.getStatus()).toBe("disconnected");

        const pA = tabA.mutate({
          mutationId: "mut-tab-a",
          type: "items.create",
          payload: { id: "from-a", title: "From Tab A", closed: false },
          optimistic: [
            {
              collection: "items",
              op: "upsert",
              item: {
                id: "from-a",
                number: null,
                identifier: null,
                title: "From Tab A",
                closed: false,
              },
            },
          ],
        });
        const pB = tabB.mutate({
          mutationId: "mut-tab-b",
          type: "items.create",
          payload: { id: "from-b", title: "From Tab B", closed: false },
          optimistic: [
            {
              collection: "items",
              op: "upsert",
              item: {
                id: "from-b",
                number: null,
                identifier: null,
                title: "From Tab B",
                closed: false,
              },
            },
          ],
        });

        // Both tabs immediately see both optimistic items and pendingCount === 2.
        await expect.poll(() => tabA.getCollection(itemsDescriptor).size).toBe(2);
        await expect.poll(() => tabB.getCollection(itemsDescriptor).size).toBe(2);
        await expect.poll(() => tabA.getPendingCount()).toBe(2);
        await expect.poll(() => tabB.getPendingCount()).toBe(2);

        // Reconnect: leader drains both mutations strictly ONCE over the wire!
        harness.setOnline(true);
        tabA.reconnect();
        tabB.reconnect();

        await Promise.all([pA, pB]);
        expect(harness.sentMutationCounts.get("mut-tab-a")).toBe(1);
        expect(harness.sentMutationCounts.get("mut-tab-b")).toBe(1);

        // Both tabs converge to identical confirmed state.
        await expect
          .poll(() =>
            tabA
              .getCollection(itemsDescriptor)
              .list()
              .map((i) => i.identifier ?? "")
              .sort((a, b) => a.localeCompare(b)),
          )
          .toEqual(["TAB-1", "TAB-2"]);
        await expect
          .poll(() =>
            tabB
              .getCollection(itemsDescriptor)
              .list()
              .map((i) => i.identifier ?? "")
              .sort((a, b) => a.localeCompare(b)),
          )
          .toEqual(["TAB-1", "TAB-2"]);

        // Leader closes -> follower takes over leadership and handles a new mutation cleanly!
        const leader = tabA.isLeader() ? tabA : tabB;
        const follower = tabA.isLeader() ? tabB : tabA;
        leader.close();

        await expect.poll(() => follower.isLeader()).toBe(true);
        await expect.poll(() => follower.getStatus()).toBe("synced");

        await follower.mutate({
          mutationId: "mut-after-failover",
          type: "items.create",
          payload: { id: "from-failover", title: "After failover", closed: false },
          optimistic: [
            {
              collection: "items",
              op: "upsert",
              item: {
                id: "from-failover",
                number: null,
                identifier: null,
                title: "After failover",
                closed: false,
              },
            },
          ],
        });
        expect(follower.getCollection(itemsDescriptor).get("from-failover")?.identifier).toBe(
          "TAB-3",
        );
      } finally {
        tabA.close();
        tabB.close();
      }
    } finally {
      harness.close();
    }
  });

  it("purges the Workspace IndexedDB replica and outbox when a member is removed (both online and offline reconnect)", async () => {
    const harness = createTestHarness();
    const idbOnline = new IDBFactory();
    const idbOffline = new IDBFactory();
    try {
      await harness.kernel.applyRosterSnapshot(
        {
          workspaceId: "ws-purge",
          workspaceKey: "PRG",
          rosterVersion: 1,
          deletedAt: null,
          members: [
            { accountId: "owner", role: "owner" },
            { accountId: "bob", role: "member" },
            { accountId: "carol", role: "member" },
          ],
        },
        { init: true },
      );

      await harness.kernel.executeMutation({
        accountId: "owner",
        mutationId: "seed-purge",
        type: "items.create",
        payload: { id: "i-secret", title: "Confidential", closed: false },
      });

      let bobRevokedReason = "";
      const bobSession = openWorkspaceSyncSession({
        workspaceId: "ws-purge",
        serviceOrigin: "https://api.test",
        getToken: () => "tok-bob",
        collections: [itemsDescriptor],
        indexedDB: idbOnline,
        broadcastChannel: null,
        onAccessRevoked: (reason) => {
          bobRevokedReason = reason;
        },
        connectWebSocket: harness.connectAs("bob"),
        fetch: harness.fetchAs("bob"),
      });

      let carolRevokedReason = "";
      const carolSession = openWorkspaceSyncSession({
        workspaceId: "ws-purge",
        serviceOrigin: "https://api.test",
        getToken: () => "tok-carol",
        collections: [itemsDescriptor],
        indexedDB: idbOffline,
        broadcastChannel: null,
        reconnectBaseDelayMs: 25,
        onAccessRevoked: (reason) => {
          carolRevokedReason = reason;
        },
        connectWebSocket: harness.connectAs("carol"),
        fetch: harness.fetchAs("carol"),
      });

      try {
        await Promise.all([bobSession.ready, carolSession.ready]);

        // Disconnect Carol so she is offline when removed.
        carolSession.close();

        // Remove both Bob (online) and Carol (offline) from the Workspace.
        await harness.kernel.applyRosterSnapshot({
          workspaceId: "ws-purge",
          workspaceKey: "PRG",
          rosterVersion: 2,
          deletedAt: null,
          members: [{ accountId: "owner", role: "owner" }],
        });

        // 1. Online Bob receives 4403 -> status revoked, collections cleared, IndexedDB deleted!
        await expect.poll(() => bobSession.getStatus()).toBe("revoked");
        expect(bobRevokedReason).toBe("member_removed");
        expect(bobSession.getCollection(itemsDescriptor).list()).toEqual([]);

        const bobVerifyStore = createIndexedDbWorkspaceStorage({
          workspaceId: "ws-purge",
          serviceOrigin: "https://api.test",
          indexedDB: idbOnline,
        });
        await expect.poll(() => bobVerifyStore.loadInitialState()).toBeNull();
        expect(await bobVerifyStore.outboxStorage.keys()).toEqual([]);
        bobVerifyStore.close();

        // 2. Offline Carol reopens app -> hits 404 on reconnect -> deletes her local IndexedDB replica too!
        const carolSession2 = openWorkspaceSyncSession({
          workspaceId: "ws-purge",
          serviceOrigin: "https://api.test",
          getToken: () => "tok-carol",
          collections: [itemsDescriptor],
          indexedDB: idbOffline,
          broadcastChannel: null,
          reconnectBaseDelayMs: 25,
          onAccessRevoked: (reason) => {
            carolRevokedReason = reason;
          },
          connectWebSocket: harness.connectAs("carol"),
          fetch: harness.fetchAs("carol"),
        });
        try {
          await expect.poll(() => carolSession2.getStatus()).toBe("revoked");
          expect(carolRevokedReason).toBeTruthy();
          expect(carolSession2.getCollection(itemsDescriptor).list()).toEqual([]);

          const carolVerifyStore = createIndexedDbWorkspaceStorage({
            workspaceId: "ws-purge",
            serviceOrigin: "https://api.test",
            indexedDB: idbOffline,
          });
          await expect.poll(() => carolVerifyStore.loadInitialState()).toBeNull();
          expect(await carolVerifyStore.outboxStorage.keys()).toEqual([]);
          carolVerifyStore.close();
        } finally {
          carolSession2.close();
        }
      } finally {
        bobSession.close();
      }
    } finally {
      harness.close();
    }
  });
});

it.each([40, 92, 101])(
  "rebuilds after recovery with an old cursor at %i even after the sequence catches up",
  async (seq) => {
    const harness = createTestHarness({ recoveryGeneration: 2 });
    const options = {
      workspaceId: "recovered",
      serviceOrigin: "https://api.test",
      accountId: "alice",
      indexedDB: new IDBFactory(),
      collections: [itemsDescriptor],
      getToken: () => "alice",
      reconnectBaseDelayMs: 5,
      connectWebSocket: harness.connectAs("alice"),
      fetch: harness.fetchAs("alice"),
    };
    await harness.kernel.applyRosterSnapshot(
      {
        workspaceId: options.workspaceId,
        workspaceKey: "PAY",
        rosterVersion: 1,
        deletedAt: null,
        members: [{ accountId: "alice", role: "owner" }],
      },
      { init: true },
    );
    const create = (i: number) =>
      harness.kernel.executeMutation({
        accountId: "alice",
        mutationId: String(i),
        type: "items.create",
        payload: { id: String(i), title: "Recovered" },
      });
    for (let i = 1; i <= 70; i++) await create(i);
    const seed = createIndexedDbWorkspaceStorage(options);
    await seed.saveSnapshot({
      workspaceKey: "PAY",
      seq,
      collections: {
        items: [{ id: "old", title: "Old", closed: false, number: 1, identifier: "PAY-1" }],
      },
    });
    seed.close();
    harness.setOnline(false);
    const a = openWorkspaceSyncSession(options);
    const b = openWorkspaceSyncSession(options);
    try {
      await Promise.all([a.localReady, b.localReady]);
      void a
        .mutate({
          mutationId: "draft",
          type: "items.create",
          payload: { id: "draft", title: "Offline" },
        })
        .catch(() => undefined);
      await expect.poll(() => a.getPendingCount()).toBe(1);
      harness.setOnline(true);
      await expect.poll(() => [a.getSeq(), b.getSeq()]).toEqual([70, 70]);
      for (let i = 71; i <= 92; i++) await create(i);
      await expect.poll(() => [a.getSeq(), b.getSeq()]).toEqual([92, 92]);
      for (const tab of [a, b]) {
        await expect.poll(() => tab.getCollection(itemsDescriptor).list().length).toBe(92);
        expect(await tab.listArchivedMutations?.()).toMatchObject([
          { mutationId: "draft", payload: { title: "Offline" } },
        ]);
      }
      expect(harness.sentMutationCounts.get("draft")).toBeUndefined();
    } finally {
      a.close();
      b.close();
      harness.close();
    }
  },
  30000,
);
