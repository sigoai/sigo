import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";

import { createProjectsWorkspaceModule } from "../server.ts";
import {
  createProjectOptimistically,
  deleteProjectOptimistically,
  restoreProjectOptimistically,
  updateProjectOptimistically,
} from "./project-client.ts";
import { createTestHarness, itemsDescriptor } from "./testing/workspace-sync-harness.ts";
import {
  WORKSPACE_CONTENT_SYNC_COLLECTIONS,
  projectEventsCollectionDescriptor,
  projectsCollectionDescriptor,
} from "./workspace-content-collections.ts";
import {
  openWorkspaceSyncSession,
  type WorkspaceMutationRejection,
} from "./workspace-sync-client.ts";
import { createIndexedDbWorkspaceStorage } from "./workspace-sync-idb.ts";

describe("WorkspaceSyncClient offline replica and undo", () => {
  it("can undo a Project deletion immediately and rolls back a stale edit with its deletion reason", async () => {
    const harness = createTestHarness({ modules: [createProjectsWorkspaceModule()] });
    const workspaceId = "ws-project-undo";
    const id = "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9";
    const rejections: WorkspaceMutationRejection[] = [];
    let session: ReturnType<typeof openWorkspaceSyncSession> | undefined;
    try {
      await harness.kernel.applyRosterSnapshot({
        workspaceId,
        workspaceKey: "PAY",
        rosterVersion: 1,
        deletedAt: null,
        members: [
          { accountId: "owner", role: "owner", name: "Mei" },
          { accountId: "alice", role: "member", name: "Alice" },
        ],
      });
      const active = openWorkspaceSyncSession({
        accountId: "alice",
        workspaceId,
        serviceOrigin: "https://api.test",
        getToken: () => "tok-alice",
        collections: [projectsCollectionDescriptor, projectEventsCollectionDescriptor],
        indexedDB: new IDBFactory(),
        broadcastChannel: null,
        autoReconnect: false,
        onMutationRejected: (rejection) => rejections.push(rejection),
        connectWebSocket: harness.connectAs("alice"),
        fetch: harness.fetchAs("alice"),
      });
      session = active;
      await active.ready;
      const current = () => active.getCollection(projectsCollectionDescriptor).get(id);
      const other = "770a1cdc-c11b-4c1f-98ac-ba8c680e45f9";
      await harness.kernel.executeMutation({
        accountId: "owner",
        mutationId: "owner-create",
        type: "projects.create",
        payload: { id: other, name: "Other" },
      });
      await expect
        .poll(() => active.getCollection(projectsCollectionDescriptor).get(other)?.name)
        .toBe("Other");
      harness.setOnline(false);
      await expect.poll(() => active.getStatus()).toBe("disconnected");
      const created = createProjectOptimistically(active, { id, name: "Payments v2" }, "alice");
      const denied = [
        updateProjectOptimistically(active, { id, status: "completed", via: "Codex" }),
        updateProjectOptimistically(active, { id: other, name: "Taken", leadAccountId: "alice" }),
        deleteProjectOptimistically(active, other, { accountId: "alice", name: "Alice" }),
      ].map((handle) => expect(handle?.confirmed).rejects.toMatchObject({ code: "FORBIDDEN" }));
      expect(current()).toMatchObject({ status: "planned", closedAt: null });
      expect(active.getCollection(projectsCollectionDescriptor).get(other)).toMatchObject({
        name: "Other",
        leadAccountId: "owner",
        deletedAt: null,
      });
      const deleted = deleteProjectOptimistically(active, id, {
        accountId: "alice",
        name: "Alice",
      });
      expect(current()).toMatchObject({ deletedBy: "alice" });
      const restored = restoreProjectOptimistically(active, id);
      expect(current()).toMatchObject({ deletedBy: null, deletedAt: null });
      harness.setOnline(true);
      active.reconnect();
      await Promise.all([created.confirmed, deleted?.confirmed, restored?.confirmed, ...denied]);
      expect(current()).toMatchObject({ name: "Payments v2", deletedAt: null });

      harness.setOnline(false);
      await expect.poll(() => active.getStatus()).toBe("disconnected");
      await harness.kernel.executeMutation({
        accountId: "owner",
        mutationId: "owner-deletion",
        type: "projects.delete",
        payload: { id },
      });
      const edit = updateProjectOptimistically(active, { id, name: "Offline edit" });
      expect(current()?.name).toBe("Offline edit");
      harness.setOnline(true);
      active.reconnect();
      await expect(edit?.confirmed).rejects.toMatchObject({ code: "CONFLICT" });
      await expect.poll(current).toMatchObject({ name: "Payments v2", deletedByName: "Mei" });
      expect(rejections).toContainEqual(
        expect.objectContaining({
          mutationId: edit?.mutationId,
          reason: "Payments v2 was deleted by Mei.",
        }),
      );
    } finally {
      session?.close();
      harness.close();
    }
  });

  it("rebases pending Project edits and discards their overlay after purge", async () => {
    const harness = createTestHarness({ modules: [createProjectsWorkspaceModule()] });
    const workspaceId = "ws-project-patch";
    const id = "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9";
    await harness.kernel.applyRosterSnapshot({
      workspaceId,
      workspaceKey: "PAY",
      rosterVersion: 1,
      deletedAt: null,
      members: [{ accountId: "alice", role: "owner", name: "Alice" }],
    });
    const remote = (type: string, payload: object) =>
      harness.kernel.executeMutation({
        accountId: "alice",
        mutationId: crypto.randomUUID(),
        type,
        payload,
      });
    await remote("projects.create", { id, name: "Payments" });
    let release: () => void = () => undefined;
    const waitForWrite = new Promise<void>((resolve) => {
      release = resolve;
    });
    const active = openWorkspaceSyncSession({
      workspaceId,
      serviceOrigin: "https://api.test",
      getToken: () => "tok-alice",
      collections: [projectsCollectionDescriptor],
      indexedDB: new IDBFactory(),
      broadcastChannel: null,
      connectWebSocket: harness.connectAs("alice"),
      outbox: {
        pendingCount: () => 0,
        async enqueue(input, send) {
          await waitForWrite;
          return send(input);
        },
      },
    });
    try {
      await active.ready;
      const current = () => active.getCollection(projectsCollectionDescriptor).get(id);
      const edit = updateProjectOptimistically(active, { id, name: "Local name" });
      expect(current()?.name).toBe("Local name");
      await remote("projects.update", { id, summary: "Remote summary" });
      await expect.poll(current).toMatchObject({ name: "Local name", summary: "Remote summary" });
      await remote("projects.delete", { id });
      await expect.poll(current).toMatchObject({ name: "Payments", deletedBy: "alice" });
      harness.advanceTime(31 * 86_400_000);
      await harness.kernel.onAlarm();
      await expect.poll(current).toBeUndefined();
      release();
      await expect(edit?.confirmed).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(current()).toBeUndefined();
    } finally {
      release();
      active.close();
      harness.close();
    }
  });

  it("refreshes a cached Backlog Project and keeps the pending edit across restart", async () => {
    const harness = createTestHarness({ modules: [createProjectsWorkspaceModule()] });
    const workspaceId = "ws-project-cache";
    const id = "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9";
    const options = {
      workspaceId,
      serviceOrigin: "https://api.test",
      accountId: "alice",
      indexedDB: new IDBFactory(),
      broadcastChannel: null,
      autoReconnect: false,
      getToken: () => "tok-alice",
      connectWebSocket: harness.connectAs("alice"),
      fetch: harness.fetchAs("alice"),
      collections: [projectsCollectionDescriptor, projectEventsCollectionDescriptor],
    } as const;
    let active: ReturnType<typeof openWorkspaceSyncSession> | undefined;
    try {
      await harness.kernel.applyRosterSnapshot({
        workspaceId,
        workspaceKey: "PAY",
        rosterVersion: 1,
        deletedAt: null,
        members: [{ accountId: "alice", role: "owner" }],
      });
      const created = await harness.kernel.executeMutation({
        accountId: "alice",
        mutationId: "seed",
        type: "projects.create",
        payload: { id, name: "Payments" },
      });
      active = openWorkspaceSyncSession(options);
      await active.ready;
      harness.setOnline(false);
      await expect.poll(() => active?.getStatus()).toBe("disconnected");
      const edit = updateProjectOptimistically(active, { id, summary: "Offline" });
      if (!edit) throw new Error("Expected a pending edit.");
      const pending = edit.confirmed.catch(() => undefined);
      await expect.poll(() => active?.getPendingCount()).toBe(1);
      active.close();
      await pending;

      const storage = createIndexedDbWorkspaceStorage(options);
      const cached = await storage.loadInitialState();
      const project = cached?.collections.projects?.[0];
      if (!cached || !project) throw new Error("Expected a cached Project.");
      const events = cached.collections.project_events ?? [];
      const statusEvent = events.find((event) => event.kind === "status");
      if (!statusEvent) throw new Error("Expected a cached status change.");
      await storage.saveSnapshot({
        ...cached,
        collections: {
          ...cached.collections,
          projects: [{ ...project, status: "backlog" }],
          project_events: [
            ...events.filter((event) => event !== statusEvent),
            { ...statusEvent, toValue: "backlog" },
          ],
        },
      });
      active = openWorkspaceSyncSession(options);
      await active.localReady;
      expect(active.getSeq()).toBe(created.seq);
      expect(active.getPendingCount()).toBe(1);
      // Invalid cached rows request a new snapshot on the next connection.
      expect(active.getStatus()).toBe("error");
      harness.setOnline(true);
      active.reconnect();
      await active.ready;
      await active.waitForOutboxIdle();
      expect(active.getCollection(projectsCollectionDescriptor).get(id)).toMatchObject({
        status: "planned",
        summary: "Offline",
      });
      expect(active.getCollection(projectEventsCollectionDescriptor).list()).toContainEqual(
        expect.objectContaining({ kind: "status", toValue: "planned" }),
      );
      expect(harness.sentMutationCounts.get(edit.mutationId)).toBe(1);
    } finally {
      active?.close();
      harness.close();
    }
  });

  it("keeps offline rows and reloads preexisting Projects when the replica adds collections", async () => {
    const harness = createTestHarness({
      modules: [createProjectsWorkspaceModule()],
    });
    const workspaceId = "ws-upgrade";
    const projectId = "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9";
    const preexistingProjectId = "2ab836ba-b760-4385-bc12-19717943871d";
    const indexedDB = new IDBFactory();
    const options = {
      workspaceId,
      serviceOrigin: "https://api.test",
      indexedDB,
      broadcastChannel: null,
      autoReconnect: false,
      getToken: () => "tok-alice",
      connectWebSocket: harness.connectAs("alice"),
      fetch: harness.fetchAs("alice"),
    } as const;
    const storage = createIndexedDbWorkspaceStorage(options);
    let legacy: ReturnType<typeof openWorkspaceSyncSession> | undefined;
    let upgraded: ReturnType<typeof openWorkspaceSyncSession> | undefined;
    try {
      await harness.kernel.applyRosterSnapshot({
        workspaceId,
        workspaceKey: "PAY",
        rosterVersion: 1,
        deletedAt: null,
        members: [{ accountId: "alice", role: "owner" }],
      });
      for (const mutation of [
        { type: "items.create", payload: { id: "i-1", title: "Cached item" } },
        { type: "projects.create", payload: { id: projectId, name: "Payments" } },
        { type: "projects.create", payload: { id: preexistingProjectId, name: "Billing" } },
      ]) {
        await harness.kernel.executeMutation({
          ...mutation,
          mutationId: `${mutation.type}:${mutation.payload.id}`,
          accountId: "alice",
        });
      }
      legacy = openWorkspaceSyncSession({ ...options, collections: [itemsDescriptor] });
      await legacy.ready;
      const renamed = await harness.kernel.executeMutation({
        type: "projects.update",
        mutationId: "rename",
        payload: { id: projectId, name: "Payments v2" },
        accountId: "alice",
      });
      await expect.poll(async () => (await storage.loadInitialState())?.seq).toBe(renamed.seq);
      legacy.close();

      harness.setOnline(false);
      upgraded = openWorkspaceSyncSession({
        ...options,
        collections: [itemsDescriptor, ...WORKSPACE_CONTENT_SYNC_COLLECTIONS],
      });
      await upgraded.localReady;
      expect(upgraded.getSeq()).toBe(renamed.seq);
      expect(upgraded.getCollection(itemsDescriptor).get("i-1")?.title).toBe("Cached item");
      expect(upgraded.getCollection(projectsCollectionDescriptor).get(projectId)?.name).toBe(
        "Payments v2",
      );
      expect(
        upgraded.getCollection(projectsCollectionDescriptor).get(preexistingProjectId),
      ).toBeUndefined();
      expect(upgraded.getCollection(projectEventsCollectionDescriptor).list()).toHaveLength(1);

      harness.setOnline(true);
      upgraded.reconnect();
      await upgraded.ready;
      expect(
        upgraded.getCollection(projectsCollectionDescriptor).get(preexistingProjectId)?.name,
      ).toBe("Billing");
      expect(upgraded.getCollection(projectEventsCollectionDescriptor).list()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "name", fromValue: null, toValue: "Payments" }),
          expect.objectContaining({ kind: "name", fromValue: null, toValue: "Billing" }),
          expect.objectContaining({ kind: "name", fromValue: "Payments", toValue: "Payments v2" }),
        ]),
      );
    } finally {
      upgraded?.close();
      legacy?.close();
      storage.close();
      harness.close();
    }
  });

  it("hydrates cached replica from IndexedDB after restart without any network", async () => {
    const harness = createTestHarness();
    const idb = new IDBFactory();
    try {
      await harness.kernel.applyRosterSnapshot(
        {
          workspaceId: "ws-restart",
          workspaceKey: "PAY",
          rosterVersion: 1,
          deletedAt: null,
          members: [{ accountId: "alice", role: "owner" }],
        },
        { init: true },
      );

      const session1 = openWorkspaceSyncSession({
        workspaceId: "ws-restart",
        serviceOrigin: "https://api.test",
        getToken: () => "tok-alice",
        collections: [itemsDescriptor],
        indexedDB: idb,
        broadcastChannel: null,
        connectWebSocket: harness.connectAs("alice"),
        fetch: harness.fetchAs("alice"),
      });
      await session1.ready;
      await session1.mutate({
        mutationId: "m-1",
        type: "items.create",
        payload: { id: "i-1", title: "Persisted item", closed: false },
        optimistic: [
          {
            collection: "items",
            op: "upsert",
            item: {
              id: "i-1",
              number: null,
              identifier: null,
              title: "Persisted item",
              closed: false,
            },
          },
        ],
      });
      await session1.waitForOutboxIdle();
      expect(session1.getSeq()).toBe(1);
      session1.close();

      // Now cut off the network completely and create a fresh session (simulating app restart).
      harness.setOnline(false);
      const session2 = openWorkspaceSyncSession({
        workspaceId: "ws-restart",
        serviceOrigin: "https://api.test",
        getToken: () => "tok-alice",
        collections: [itemsDescriptor],
        indexedDB: idb,
        broadcastChannel: null,
        reconnectBaseDelayMs: 50,
        connectWebSocket: harness.connectAs("alice"),
        fetch: harness.fetchAs("alice"),
      });
      try {
        await session2.localReady;
        expect(session2.getSeq()).toBe(1);
        expect(session2.getWorkspaceKey()).toBe("PAY");
        expect(session2.getCollection(itemsDescriptor).get("i-1")).toEqual({
          id: "i-1",
          number: 1,
          identifier: "PAY-1",
          title: "Persisted item",
          closed: false,
        });

        // Queue a mutation while offline, then close BEFORE reconnecting (simulating crash/quit while offline).
        void session2
          .mutate({
            mutationId: "m-offline-restart",
            type: "items.create",
            payload: { id: "i-2", title: "Queued before restart", closed: false },
            optimistic: [
              {
                collection: "items",
                op: "upsert",
                item: {
                  id: "i-2",
                  number: null,
                  identifier: null,
                  title: "Queued before restart",
                  closed: false,
                },
              },
            ],
          })
          .catch(() => undefined);
        await expect.poll(() => session2.getPendingCount()).toBe(1);
      } finally {
        session2.close();
      }

      // Third session starts offline: restores both synced i-1 AND pending optimistic i-2, then replays when online!
      const acknowledged: string[] = [];
      const session3 = openWorkspaceSyncSession({
        workspaceId: "ws-restart",
        serviceOrigin: "https://api.test",
        getToken: () => "tok-alice",
        collections: [itemsDescriptor],
        indexedDB: idb,
        broadcastChannel: null,
        reconnectBaseDelayMs: 25,
        onMutationAcknowledged: (type, ack) => acknowledged.push(`${type}:${ack.mutationId}`),
        connectWebSocket: harness.connectAs("alice"),
        fetch: harness.fetchAs("alice"),
      });
      try {
        await session3.localReady;
        expect(session3.getPendingCount()).toBe(1);
        expect(session3.getCollection(itemsDescriptor).get("i-2")).toMatchObject({
          id: "i-2",
          number: null,
          title: "Queued before restart",
        });

        harness.setOnline(true);
        session3.reconnect();
        await session3.ready;
        await session3.waitForOutboxIdle();

        expect(acknowledged).toEqual(["items.create:m-offline-restart"]);
        expect(session3.getPendingCount()).toBe(0);
        expect(session3.getCollection(itemsDescriptor).get("i-2")).toEqual({
          id: "i-2",
          number: 2,
          identifier: "PAY-2",
          title: "Queued before restart",
          closed: false,
        });
      } finally {
        session3.close();
      }
    } finally {
      harness.close();
    }
  });
});
