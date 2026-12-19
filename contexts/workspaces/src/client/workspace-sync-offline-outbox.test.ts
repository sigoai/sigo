import "fake-indexeddb/auto";
import { createIndexedDbSyncStorage } from "@sigo/sync-client";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { createTestHarness, itemsDescriptor } from "./testing/workspace-sync-harness.ts";
import {
  defineWorkspaceCollection,
  openWorkspaceSyncSession,
  type WorkspaceMutationRejection,
} from "./workspace-sync-client.ts";
import { workspaceSyncMetadataFields } from "./workspace-sync-idb.ts";

describe("WorkspaceSyncClient offline outbox and rejections", () => {
  it("queues offline mutations in IndexedDB, survives restart, replays FIFO on reconnect, and deduplicates lost-ack retries", async () => {
    const harness = createTestHarness();
    const idbA = new IDBFactory();
    const idbB = new IDBFactory();
    try {
      await harness.kernel.applyRosterSnapshot(
        {
          workspaceId: "ws-offline",
          workspaceKey: "OFF",
          rosterVersion: 1,
          deletedAt: null,
          members: [
            { accountId: "alice", role: "owner" },
            { accountId: "bob", role: "member" },
          ],
        },
        { init: true },
      );

      const sessionA = openWorkspaceSyncSession({
        workspaceId: "ws-offline",
        serviceOrigin: "https://api.test",
        getToken: () => "tok-alice",
        collections: [itemsDescriptor],
        indexedDB: idbA,
        broadcastChannel: null,
        reconnectBaseDelayMs: 25,
        connectWebSocket: harness.connectAs("alice"),
        fetch: harness.fetchAs("alice"),
      });
      await sessionA.ready;

      // Go offline and queue create -> update -> update -> create -> delete (strict order matters!).
      harness.setOnline(false);
      await expect.poll(() => sessionA.getStatus()).toBe("disconnected");

      const p1 = sessionA.mutate({
        mutationId: "m-create-1",
        type: "items.create",
        payload: { id: "i-1", title: "Draft 1", closed: false },
        optimistic: [
          {
            collection: "items",
            op: "upsert",
            item: { id: "i-1", number: null, identifier: null, title: "Draft 1", closed: false },
          },
        ],
      });
      const p2 = sessionA.mutate({
        mutationId: "m-update-1",
        type: "items.update",
        payload: { id: "i-1", title: "Final title" },
        optimistic: [
          {
            collection: "items",
            op: "upsert",
            item: {
              id: "i-1",
              number: null,
              identifier: null,
              title: "Final title",
              closed: false,
            },
          },
        ],
      });
      const p3 = sessionA.mutate({
        mutationId: "m-create-2",
        type: "items.create",
        payload: { id: "i-2", title: "Temp item", closed: false },
        optimistic: [
          {
            collection: "items",
            op: "upsert",
            item: { id: "i-2", number: null, identifier: null, title: "Temp item", closed: false },
          },
        ],
      });
      const p4 = sessionA.mutate({
        mutationId: "m-delete-2",
        type: "items.delete",
        payload: { id: "i-2" },
        optimistic: [{ collection: "items", op: "delete", id: "i-2" }],
      });

      // Immediately visible locally while offline!
      const itemsA = sessionA.getCollection(itemsDescriptor);
      expect(itemsA.get("i-1")?.title).toBe("Final title");
      expect(itemsA.get("i-2")).toBeUndefined();
      await expect.poll(() => sessionA.getPendingCount()).toBe(4);

      // Simulate a lost ack on the very first replayed mutation (`m-create-1`):
      // Server commits it, drops the socket before ack, client reconnects and retries the exact same mutationId.
      harness.dropNextAck();
      harness.setOnline(true);
      sessionA.reconnect();

      const [ack1, ack2, ack3, ack4] = await Promise.all([p1, p2, p3, p4]);
      expect(ack1.mutationId).toBe("m-create-1");
      expect(ack1.deduplicated).toBe(true);
      expect(harness.sentMutationCounts.get("m-create-1")).toBe(2);
      expect(ack2.mutationId).toBe("m-update-1");
      expect(ack3.mutationId).toBe("m-create-2");
      expect(ack4.mutationId).toBe("m-delete-2");
      expect(sessionA.getPendingCount()).toBe(0);

      // Verify `m-create-1` was deduplicated (number 1 for i-1, number 2 for i-2, no duplicate row or skipped number!).
      expect(itemsA.get("i-1")).toEqual({
        id: "i-1",
        number: 1,
        identifier: "OFF-1",
        title: "Final title",
        closed: false,
      });
      expect(itemsA.get("i-2")).toBeUndefined();

      // Client B connects and sees the exact same final state.
      const sessionB = openWorkspaceSyncSession({
        workspaceId: "ws-offline",
        serviceOrigin: "https://api.test",
        getToken: () => "tok-bob",
        collections: [itemsDescriptor],
        indexedDB: idbB,
        broadcastChannel: null,
        connectWebSocket: harness.connectAs("bob"),
        fetch: harness.fetchAs("bob"),
      });
      try {
        await sessionB.ready;
        expect(sessionB.getCollection(itemsDescriptor).list()).toEqual([
          {
            id: "i-1",
            number: 1,
            identifier: "OFF-1",
            title: "Final title",
            closed: false,
          },
        ]);
      } finally {
        sessionB.close();
        sessionA.close();
      }
    } finally {
      harness.close();
    }
  });

  it("rolls back locally and emits structured rejection events when offline mutations are rejected (deleted item or demoted to Guest)", async () => {
    const harness = createTestHarness();
    const idbA = new IDBFactory();
    const rejections: WorkspaceMutationRejection[] = [];
    try {
      await harness.kernel.applyRosterSnapshot(
        {
          workspaceId: "ws-rej",
          workspaceKey: "REJ",
          rosterVersion: 1,
          deletedAt: null,
          members: [
            { accountId: "owner", role: "owner" },
            { accountId: "alice", role: "member" },
          ],
        },
        { init: true },
      );

      // Seed item-1 on server.
      await harness.kernel.executeMutation({
        accountId: "owner",
        mutationId: "seed-1",
        type: "items.create",
        payload: { id: "i-1", title: "Original", closed: false },
      });

      const sessionA = openWorkspaceSyncSession({
        workspaceId: "ws-rej",
        serviceOrigin: "https://api.test",
        getToken: () => "tok-alice",
        collections: [itemsDescriptor],
        indexedDB: idbA,
        broadcastChannel: null,
        reconnectBaseDelayMs: 25,
        onMutationRejected: (rejection) => {
          rejections.push(rejection);
        },
        connectWebSocket: harness.connectAs("alice"),
        fetch: harness.fetchAs("alice"),
      });

      try {
        await sessionA.ready;
        expect(sessionA.getCollection(itemsDescriptor).get("i-1")?.title).toBe("Original");

        // Go offline: Alice edits i-1, while Owner deletes i-1 on the server.
        harness.setOnline(false);
        await expect.poll(() => sessionA.getStatus()).toBe("disconnected");

        await harness.kernel.executeMutation({
          accountId: "owner",
          mutationId: "owner-del-1",
          type: "items.delete",
          payload: { id: "i-1" },
        });

        const editPromise = sessionA.mutate({
          mutationId: "alice-edit-deleted",
          type: "items.update",
          payload: { id: "i-1", title: "Edited while offline" },
          optimistic: [
            {
              collection: "items",
              op: "upsert",
              item: {
                id: "i-1",
                number: 1,
                identifier: "REJ-1",
                title: "Edited while offline",
                closed: false,
              },
            },
          ],
        });
        expect(sessionA.getCollection(itemsDescriptor).get("i-1")?.title).toBe(
          "Edited while offline",
        );

        // Reconnect: edit is rejected with NOT_FOUND, rolled back locally, and rejection event carries reason.
        harness.setOnline(true);
        sessionA.reconnect();
        await expect(editPromise).rejects.toMatchObject({ code: "NOT_FOUND" });
        expect(sessionA.getCollection(itemsDescriptor).get("i-1")).toBeUndefined();
        expect(rejections).toContainEqual(
          expect.objectContaining({
            mutationId: "alice-edit-deleted",
            code: "NOT_FOUND",
            reason: expect.stringMatching(/deleted/i),
          }),
        );

        // Now go offline again, demote Alice to Guest, and queue a create while offline.
        harness.setOnline(false);
        await expect.poll(() => sessionA.getStatus()).toBe("disconnected");

        await harness.kernel.applyRosterSnapshot({
          workspaceId: "ws-rej",
          workspaceKey: "REJ",
          rosterVersion: 2,
          deletedAt: null,
          members: [
            { accountId: "owner", role: "owner" },
            { accountId: "alice", role: "guest" },
          ],
        });

        const guestCreatePromise = sessionA.mutate({
          mutationId: "alice-create-as-guest",
          type: "items.create",
          payload: { id: "i-guest", title: "Should roll back", closed: false },
          optimistic: [
            {
              collection: "items",
              op: "upsert",
              item: {
                id: "i-guest",
                number: null,
                identifier: null,
                title: "Should roll back",
                closed: false,
              },
            },
          ],
        });
        expect(sessionA.getCollection(itemsDescriptor).get("i-guest")?.title).toBe(
          "Should roll back",
        );

        harness.setOnline(true);
        sessionA.reconnect();
        await expect(guestCreatePromise).rejects.toMatchObject({ code: "GUEST_READ_ONLY" });
        expect(sessionA.getCollection(itemsDescriptor).get("i-guest")).toBeUndefined();
        expect(sessionA.getPendingCount()).toBe(0);
        expect(rejections).toContainEqual(
          expect.objectContaining({
            mutationId: "alice-create-as-guest",
            code: "GUEST_READ_ONLY",
            reason: expect.stringMatching(/read-only/i),
          }),
        );
      } finally {
        sessionA.close();
      }
    } finally {
      harness.close();
    }
  });
});

it("rehydrates the legacy offline outbox for one Account and replays it after reconnect", async () => {
  const harness = createTestHarness();
  const indexedDB = new IDBFactory();
  const options = {
    workspaceId: "ws-upgrade",
    serviceOrigin: "https://api.test",
    getToken: () => "tok-alice",
    collections: [itemsDescriptor],
    indexedDB,
    broadcastChannel: null,
    autoReconnect: false,
    connectWebSocket: harness.connectAs("alice"),
    fetch: harness.fetchAs("alice"),
  };
  const sessions: ReturnType<typeof openWorkspaceSyncSession>[] = [];
  try {
    await harness.kernel.applyRosterSnapshot(
      {
        workspaceId: options.workspaceId,
        workspaceKey: "UPG",
        rosterVersion: 1,
        deletedAt: null,
        members: [
          { accountId: "alice", role: "owner" },
          { accountId: "bob", role: "member" },
        ],
      },
      { init: true },
    );
    const legacy = openWorkspaceSyncSession(options);
    sessions.push(legacy);
    await legacy.ready;
    await legacy.mutate({
      mutationId: "legacy-cached",
      type: "items.create",
      payload: { id: "cached", title: "Already synced", closed: false },
    });
    await legacy.waitForOutboxIdle();
    harness.setOnline(false);
    await expect.poll(() => legacy.getStatus()).toBe("disconnected");
    const queued = legacy
      .mutate({
        mutationId: "legacy-draft",
        type: "items.create",
        payload: { id: "draft", title: "Kept through upgrade", closed: false },
        optimistic: [
          {
            collection: "items",
            op: "upsert",
            item: {
              id: "draft",
              number: null,
              identifier: null,
              title: "Kept through upgrade",
              closed: false,
            },
          },
        ],
      })
      .catch(() => undefined);
    await expect.poll(() => legacy.getPendingCount()).toBe(1);
    legacy.close();
    await queued;

    const upgraded = openWorkspaceSyncSession({ ...options, accountId: "alice" });
    sessions.push(upgraded);
    await upgraded.localReady;
    expect(upgraded.getWorkspaceKey()).toBe("UPG");
    expect(upgraded.getCollection(itemsDescriptor).get("cached")?.title).toBe("Already synced");
    expect(upgraded.getPendingCount()).toBe(1);
    expect(upgraded.getCollection(itemsDescriptor).get("draft")?.title).toBe(
      "Kept through upgrade",
    );

    const other = openWorkspaceSyncSession({
      ...options,
      accountId: "bob",
      getToken: () => "tok-bob",
    });
    sessions.push(other);
    await other.localReady;
    expect(other.getPendingCount()).toBe(0);
    expect(other.getCollection(itemsDescriptor).list()).toEqual([]);

    harness.setOnline(true);
    upgraded.reconnect();
    await upgraded.ready;
    await upgraded.waitForOutboxIdle();
    expect(upgraded.getCollection(itemsDescriptor).get("draft")?.identifier).toBe("UPG-2");
    expect(harness.sentMutationCounts.get("legacy-draft")).toBe(1);
    upgraded.close();

    const reopened = openWorkspaceSyncSession({ ...options, accountId: "alice" });
    sessions.push(reopened);
    await reopened.localReady;
    expect(reopened.getPendingCount()).toBe(0);
    expect(reopened.getCollection(itemsDescriptor).get("draft")?.identifier).toBe("UPG-2");
    await reopened.ready;
    expect(harness.sentMutationCounts.get("legacy-draft")).toBe(1);
  } finally {
    for (const session of sessions) session.close();
    harness.close();
  }
});

it.each([2, 3])(
  "upgrades a v%i Task replica, refreshes its labels and groups, and resumes its queued write exactly once",
  async (version) => {
    const descriptor = defineWorkspaceCollection({
      name: "tasks",
      schema: z.object({ id: z.string(), title: z.string(), labelIds: z.array(z.string()) }),
      getKey: (task) => task.id,
    });
    const groupDescriptor = defineWorkspaceCollection({
      name: "task_label_groups",
      schema: z.object({ id: z.string(), name: z.string() }),
      getKey: (group) => group.id,
    });
    const group = { id: "type", name: "Type" };
    const task = { id: "task-1", title: "Cached title", labelIds: ["bug"] };
    const harness = createTestHarness({
      modules: [
        {
          name: "tasks",
          readSnapshot: () => [
            { collection: "tasks", items: [task] },
            { collection: "task_label_groups", items: [group] },
          ],
          mutations: {
            "tasks.update"(ctx, raw) {
              const patch = z.object({ id: z.string(), title: z.string() }).parse(raw);
              task.title = patch.title;
              ctx.emitChange({
                collection: "tasks",
                op: "upsert",
                entityId: task.id,
                payload: task,
              });
              return { task };
            },
          },
        },
      ],
    });
    const indexedDB = new IDBFactory();
    const options = {
      workspaceId: "old-task-replica",
      serviceOrigin: "https://api.test",
      dbName: "task-replica-upgrade-fixture",
      indexedDB,
      broadcastChannel: null,
      autoReconnect: false,
      getToken: () => "tok-alice",
      collections: [descriptor, groupDescriptor],
      connectWebSocket: harness.connectAs("alice"),
      fetch: harness.fetchAs("alice"),
    } as const;
    const oldStore = createIndexedDbSyncStorage({
      ...options,
      scopeId: options.workspaceId,
      metadataFields: workspaceSyncMetadataFields,
      version,
    });
    const sessions: ReturnType<typeof openWorkspaceSyncSession>[] = [];
    try {
      await harness.kernel.applyRosterSnapshot({
        workspaceId: options.workspaceId,
        workspaceKey: "PAY",
        rosterVersion: 1,
        deletedAt: null,
        members: [{ accountId: "alice", role: "owner" }],
      });
      const anchor = await harness.kernel.executeMutation({
        accountId: "alice",
        type: "items.create",
        mutationId: "anchor",
        payload: { id: "i-1", title: "Established cursor" },
      });
      await oldStore.saveSnapshot({
        seq: anchor.seq,
        scopeKey: "PAY",
        role: "owner",
        collections: {
          tasks: [
            {
              id: task.id,
              title: task.title,
              sortKey: null,
              ...(version === 3 && { labelIds: ["bug"] }),
            },
          ],
        },
      });
      harness.setOnline(false);
      const first = openWorkspaceSyncSession(options);
      sessions.push(first);
      await first.localReady;
      expect(first.getCollection(descriptor).get(task.id)?.labelIds).toEqual(
        version === 3 ? ["bug"] : [],
      );
      expect(first.getCollection(groupDescriptor).list()).toEqual([]);
      const queued = first
        .mutate({
          mutationId: "original-task-update-id",
          type: "tasks.update",
          payload: { id: task.id, title: "Offline edit" },
          optimistic: [
            { collection: "tasks", op: "patch", id: task.id, patch: { title: "Offline edit" } },
          ],
        })
        .catch(() => undefined);
      await expect.poll(() => first.getPendingCount()).toBe(1);
      first.close();
      await queued;

      const reopened = openWorkspaceSyncSession(options);
      sessions.push(reopened);
      await reopened.localReady;
      expect(reopened.getCollection(descriptor).get(task.id)?.title).toBe("Offline edit");
      expect(reopened.getPendingCount()).toBe(1);
      harness.setOnline(true);
      reopened.reconnect();
      await reopened.ready;
      await reopened.waitForOutboxIdle();
      expect(reopened.getCollection(descriptor).get(task.id)).toMatchObject({
        id: task.id,
        title: "Offline edit",
        labelIds: ["bug"],
      });
      expect(reopened.getCollection(groupDescriptor).list()).toEqual([group]);
      expect(harness.sentMutationCounts.get("original-task-update-id")).toBe(1);
      await expect.poll(async () => (await oldStore.loadInitialState())?.replicaVersion).toBe(6);
    } finally {
      for (const session of sessions) session.close();
      oldStore.close();
      harness.close();
    }
  },
);

it("restores a v4 queued Task move with its existing Sub-task order and labels", async () => {
  const descriptor = defineWorkspaceCollection({
    name: "tasks",
    schema: z.looseObject({
      id: z.string(),
      parentTaskId: z.string().nullable(),
      subTaskOrderKey: z.string().nullable(),
      labelIds: z.array(z.string()),
    }),
    getKey: (task) => task.id,
  });
  const harness = createTestHarness();
  const indexedDB = new IDBFactory();
  const options = {
    workspaceId: "old-task-move-replica",
    serviceOrigin: "https://api.test",
    dbName: "task-move-upgrade-fixture",
    indexedDB,
    broadcastChannel: null,
    autoReconnect: false,
    getToken: () => "tok-alice",
    collections: [descriptor],
    connectWebSocket: harness.connectAs("alice"),
    fetch: harness.fetchAs("alice"),
  } as const;
  const oldStore = createIndexedDbSyncStorage({
    ...options,
    scopeId: options.workspaceId,
    metadataFields: workspaceSyncMetadataFields,
    version: 4,
  });
  const sessions: ReturnType<typeof openWorkspaceSyncSession>[] = [];
  try {
    await oldStore.saveSnapshot({
      seq: 1,
      scopeKey: "PAY",
      role: "owner",
      collections: {
        tasks: [
          { id: "first", parentTaskId: "parent", sortKey: "a0", labelIds: [] },
          { id: "second", parentTaskId: "parent", sortKey: "a1", labelIds: ["bug"] },
        ],
      },
    });
    harness.setOnline(false);
    const first = openWorkspaceSyncSession(options);
    sessions.push(first);
    await first.localReady;
    const queued = first
      .mutate({
        mutationId: "legacy-task-move",
        type: "tasks.move",
        payload: { ids: ["second"], parentTaskId: "parent", beforeTaskId: "first" },
        optimistic: [
          {
            collection: "tasks",
            op: "patch",
            id: "second",
            patch: { parentTaskId: "parent", sortKey: "Zz" },
          },
        ],
      })
      .catch(() => undefined);
    await expect.poll(() => first.getPendingCount()).toBe(1);
    first.close();
    await queued;

    const reopened = openWorkspaceSyncSession(options);
    sessions.push(reopened);
    await reopened.localReady;
    expect(reopened.getPendingCount()).toBe(1);
    expect(reopened.getCollection(descriptor).get("second")).toEqual({
      id: "second",
      parentTaskId: "parent",
      subTaskOrderKey: "Zz",
      manualOrderKey: "a490071992547409910000000000000000V",
      labelIds: ["bug"],
    });
    expect(reopened.getCollection(descriptor).get("first")?.subTaskOrderKey).toBe("a0");
  } finally {
    for (const session of sessions) session.close();
    oldStore.close();
    harness.close();
  }
});
