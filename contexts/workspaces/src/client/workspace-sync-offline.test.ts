import "fake-indexeddb/auto";
import { RPCHandler as FetchRPCHandler } from "@orpc/server/fetch";
import { encodeHibernationRPCEvent, HibernationPlugin } from "@orpc/server/hibernation";
import { RPCHandler as WebSocketRPCHandler } from "@orpc/server/websocket";
import { openNodeSqliteStore, type NamespaceMigrationSet } from "@sigo/sqlite-store";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  buildInitialSyncEvents,
  createProjectsWorkspaceModule,
  createWorkspaceDocumentsModule,
  WorkspaceStoreError,
  WorkspaceStoreKernel,
  workspaceSyncRouter,
  type WorkspaceContentModule,
} from "../server.ts";
import { WORKSPACE_CHANGE_LOG_RETENTION_MS, workspaceSyncRpcBasePath } from "../sync-contract.ts";
import {
  createProjectOptimistically,
  deleteProjectOptimistically,
  restoreProjectOptimistically,
  updateProjectOptimistically,
} from "./project-client.ts";
import {
  WORKSPACE_CONTENT_SYNC_COLLECTIONS,
  documentsCollectionDescriptor,
  projectEventsCollectionDescriptor,
  projectsCollectionDescriptor,
} from "./workspace-content-collections.ts";
import {
  defineWorkspaceCollection,
  openWorkspaceSyncSession,
  type WorkspaceMutationRejection,
  type WorkspaceSyncCollectionDescriptor,
  type WorkspaceSyncProgress,
  type WorkspaceSyncWebSocket,
} from "./workspace-sync-client.ts";
import { createIndexedDbWorkspaceStorage } from "./workspace-sync-idb.ts";

const itemSchema = z.object({
  id: z.string(),
  number: z.number().int().nullable(),
  identifier: z.string().nullable(),
  title: z.string(),
  closed: z.boolean(),
});
type TestItem = z.infer<typeof itemSchema>;

const itemsDescriptor: WorkspaceSyncCollectionDescriptor<TestItem> = defineWorkspaceCollection({
  name: "items",
  schema: itemSchema,
  getKey: (item) => item.id,
});

const ITEMS_MIGRATIONS: NamespaceMigrationSet = {
  namespace: "items",
  prefix: "itm_",
  migrations: [
    {
      version: 1,
      name: "create_itm_rows",
      sql: `
        CREATE TABLE itm_rows (
          id TEXT PRIMARY KEY,
          number INTEGER NOT NULL UNIQUE,
          title TEXT NOT NULL,
          closed INTEGER NOT NULL DEFAULT 0,
          deleted_at INTEGER
        );
      `,
    },
  ],
};

function createItemsModule(): WorkspaceContentModule {
  return {
    name: "items",
    migrations: ITEMS_MIGRATIONS,
    mutations: {
      "items.create": (ctx, rawPayload) => {
        const input = z
          .object({ id: z.string(), title: z.string(), closed: z.boolean().default(false) })
          .parse(rawPayload);
        const number = ctx.nextCounter("item_number");
        ctx.tx.run(
          "INSERT INTO itm_rows (id, number, title, closed, deleted_at) VALUES (?, ?, ?, ?, NULL)",
          input.id,
          number,
          input.title,
          input.closed ? 1 : 0,
        );
        const item: TestItem = {
          id: input.id,
          number,
          identifier: `${ctx.workspaceKey}-${String(number)}`,
          title: input.title,
          closed: input.closed,
        };
        ctx.emitChange({
          collection: "items",
          op: "upsert",
          entityId: item.id,
          payload: item,
        });
        return { item };
      },
      "items.update": (ctx, rawPayload) => {
        const input = z.object({ id: z.string(), title: z.string() }).parse(rawPayload);
        const existing = ctx.tx.get(
          "SELECT id, number, title, closed, deleted_at FROM itm_rows WHERE id = ?",
          input.id,
        );
        if (!existing || existing["deleted_at"] !== null) {
          throw new WorkspaceStoreError("NOT_FOUND", `Item ${input.id} was deleted.`);
        }
        ctx.tx.run("UPDATE itm_rows SET title = ? WHERE id = ?", input.title, input.id);
        const num = Number(existing["number"]);
        const item: TestItem = {
          id: input.id,
          number: num,
          identifier: `${ctx.workspaceKey}-${String(num)}`,
          title: input.title,
          closed: existing["closed"] === 1,
        };
        ctx.emitChange({
          collection: "items",
          op: "upsert",
          entityId: item.id,
          payload: item,
        });
        return { item };
      },
      "items.delete": (ctx, rawPayload) => {
        const input = z.object({ id: z.string() }).parse(rawPayload);
        const existing = ctx.tx.get("SELECT id, deleted_at FROM itm_rows WHERE id = ?", input.id);
        if (!existing || existing["deleted_at"] !== null) {
          throw new WorkspaceStoreError("NOT_FOUND", `Item ${input.id} not found.`);
        }
        ctx.tx.run("UPDATE itm_rows SET deleted_at = ? WHERE id = ?", ctx.now, input.id);
        ctx.emitChange({
          collection: "items",
          op: "delete",
          entityId: input.id,
          payload: null,
        });
        return { deleted: true };
      },
    },
    readSnapshot: (tx, workspaceKey) => {
      const rows = tx.all(
        "SELECT id, number, title, closed FROM itm_rows WHERE deleted_at IS NULL ORDER BY number ASC",
      );
      const mapRow = (row: Record<string, unknown>): TestItem => {
        const num = Number(row["number"]);
        return {
          id: String(row["id"]),
          number: num,
          identifier: `${workspaceKey}-${String(num)}`,
          title: String(row["title"]),
          closed: row["closed"] === 1,
        };
      };
      const openItems = rows.filter((row) => row["closed"] === 0).map(mapRow);
      const closedItems = rows.filter((row) => row["closed"] === 1).map(mapRow);
      return [
        // Intentionally emit closed before open to prove router/kernel sends open first.
        { collection: "items", phase: "closed", items: closedItems },
        { collection: "items", phase: "open", items: openItems },
      ];
    },
  };
}

interface PairedSocket extends WorkspaceSyncWebSocket {
  dispatchIncoming(data: string): void;
  simulateRemoteClose(code?: number, reason?: string): void;
}

function createInMemorySocketPair(): { client: PairedSocket; server: PairedSocket } {
  const makeSide = (peer: () => PairedSocket): PairedSocket => {
    const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
    let state = 1;
    const invoke = (listener: EventListenerOrEventListenerObject, event: Event) => {
      if (typeof listener === "function") listener(event);
      else listener.handleEvent(event);
    };
    const socket: PairedSocket = {
      get readyState() {
        return state;
      },
      send(data) {
        if (state !== 1) throw new Error("Socket not open");
        const str = typeof data === "string" ? data : new TextDecoder().decode(data as ArrayBuffer);
        queueMicrotask(() => peer().dispatchIncoming(str));
      },
      close(code = 1000, reason = "") {
        if (state === 3) return;
        state = 3;
        const closeEv = new CloseEvent("close", { code, reason });
        for (const fn of listeners.get("close") ?? []) invoke(fn, closeEv);
        queueMicrotask(() => peer().simulateRemoteClose(code, reason));
      },
      addEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
        if (!listener) return;
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(listener);
      },
      removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null) {
        if (!listener) return;
        listeners.get(type)?.delete(listener);
      },
      dispatchIncoming(data: string) {
        if (state !== 1) return;
        const msgEv = new MessageEvent("message", { data });
        for (const fn of listeners.get("message") ?? []) invoke(fn, msgEv);
      },
      simulateRemoteClose(code = 1000, reason = "") {
        if (state === 3) return;
        state = 3;
        const closeEv = new CloseEvent("close", { code, reason });
        for (const fn of listeners.get("close") ?? []) invoke(fn, closeEv);
      },
    };
    return socket;
  };
  let client!: PairedSocket;
  let server!: PairedSocket;
  client = makeSide(() => server);
  server = makeSide(() => client);
  return { client, server };
}

function createTestHarness(options?: {
  readonly snapshotChunkSize?: number;
  readonly modules?: readonly WorkspaceContentModule[];
}) {
  const store = openNodeSqliteStore(":memory:");
  let currentTime = 1_700_000_000_000;
  let online = true;
  let dropNextMutationAck = false;
  const sentMutationCounts = new Map<string, number>();
  const serverSockets = new Map<
    string,
    { ws: PairedSocket; accountId: string; syncStreamId: string | null }
  >();

  const kernel = new WorkspaceStoreKernel({
    store,
    modules: [createItemsModule(), ...(options?.modules ?? [])],
    now: () => currentTime,
    onBroadcastChanges: (changes, excludeSocketId) => {
      for (const [socketId, entry] of serverSockets) {
        if (socketId === excludeSocketId || !entry.syncStreamId) continue;
        for (const change of changes) {
          entry.ws.send(encodeHibernationRPCEvent(entry.syncStreamId, { type: "delta", change }));
        }
      }
    },
    onBroadcastRosterUpdated: (accountId, event) => {
      for (const [, entry] of serverSockets) {
        if (entry.accountId !== accountId || !entry.syncStreamId) continue;
        entry.ws.send(
          encodeHibernationRPCEvent(entry.syncStreamId, {
            type: "roster_updated",
            workspaceKey: event.workspaceKey,
            role: event.role,
          }),
        );
      }
    },
    onCloseMemberSockets: (accountId, reason) => {
      for (const [, entry] of serverSockets) {
        if (entry.accountId === accountId) {
          entry.ws.close(4403, reason);
        }
      }
    },
  });

  const wsHandler = new WebSocketRPCHandler(workspaceSyncRouter, {
    plugins: [new HibernationPlugin()],
  });
  const httpHandler = new FetchRPCHandler(workspaceSyncRouter);

  let socketSeq = 0;

  function connectAs(accountId: string) {
    return async (): Promise<WorkspaceSyncWebSocket> => {
      if (!online) {
        throw new Error("Network offline");
      }
      if (!kernel.getMemberRole(accountId)) {
        const error = new Error("WebSocket upgrade failed with status 404");
        throw error;
      }
      const socketId = `sock-${String(++socketSeq)}`;
      const { client, server } = createInMemorySocketPair();
      const entry = { ws: server, accountId, syncStreamId: null as string | null };
      serverSockets.set(socketId, entry);

      server.addEventListener("message", (event) => {
        const data = (event as { data: string }).data;
        const mutIdMatch = /"mutationId"\s*:\s*"([^"]+)"/.exec(data);
        const mutId = mutIdMatch?.[1];
        if (mutId) {
          sentMutationCounts.set(mutId, (sentMutationCounts.get(mutId) ?? 0) + 1);
        }
        const shouldDropAck = dropNextMutationAck && mutId !== undefined;
        if (shouldDropAck) {
          dropNextMutationAck = false;
        }
        const wrappedServer: WorkspaceSyncWebSocket = shouldDropAck
          ? {
              ...server,
              send() {
                // Commit happened on server, then network dropped before ack could reach client!
                server.close(1006, "network_drop_after_commit");
              },
            }
          : server;
        void wsHandler.message(wrappedServer, data, {
          context: {
            kernel,
            accountId,
            socketId,
            onSyncStreamOpened: (streamId, initial) => {
              entry.syncStreamId = streamId;
              for (const ev of buildInitialSyncEvents(initial, options?.snapshotChunkSize ?? 500)) {
                server.send(encodeHibernationRPCEvent(streamId, ev));
              }
            },
          },
        });
      });
      server.addEventListener("close", () => {
        serverSockets.delete(socketId);
        wsHandler.close(server);
      });
      return client;
    };
  }

  function fetchAs(accountId: string): typeof globalThis.fetch {
    return async (input, init) => {
      if (!online) {
        throw new TypeError("Failed to fetch: offline");
      }
      const req = input instanceof Request ? input : new Request(input, init);
      const workspaceId = kernel.getWorkspaceId() ?? "ws-1";
      const result = await httpHandler.handle(req, {
        prefix: workspaceSyncRpcBasePath(workspaceId),
        context: { kernel, accountId },
      });
      return result.matched ? result.response : new Response(null, { status: 404 });
    };
  }

  return {
    store,
    kernel,
    sentMutationCounts,
    connectAs,
    fetchAs,
    setOnline(next: boolean) {
      online = next;
      if (!next) {
        const active = Array.from(serverSockets.values());
        for (const entry of active) {
          entry.ws.close(1006, "offline");
        }
      }
    },
    dropNextAck() {
      dropNextMutationAck = true;
    },
    advanceTime(ms: number) {
      currentTime += ms;
    },
    close() {
      store.close();
    },
  };
}

describe("WorkspaceSyncClient offline, persistence, rollback, snapshot, and multi-tab", () => {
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
      harness.setOnline(false);
      await expect.poll(() => active.getStatus()).toBe("disconnected");
      const created = createProjectOptimistically(active, { id, name: "Payments v2" }, "alice");
      const deleted = deleteProjectOptimistically(active, id, {
        accountId: "alice",
        name: "Alice",
      });
      expect(current()).toMatchObject({ deletedBy: "alice" });
      const restored = restoreProjectOptimistically(active, id);
      expect(current()).toMatchObject({ deletedBy: null, deletedAt: null });
      harness.setOnline(true);
      active.reconnect();
      await Promise.all([created.confirmed, deleted?.confirmed, restored?.confirmed]);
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

  it("keeps offline rows and reloads preexisting Projects when the replica adds collections", async () => {
    const harness = createTestHarness({
      modules: [createProjectsWorkspaceModule(), createWorkspaceDocumentsModule()],
    });
    const workspaceId = "ws-upgrade";
    const projectId = "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9";
    const documentId = "2ab836ba-b760-4385-bc12-19717943871d";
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
        { type: "documents.create", payload: { id: documentId, title: "Brief" } },
      ]) {
        await harness.kernel.executeMutation({
          ...mutation,
          mutationId: mutation.type,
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
      expect(upgraded.getCollection(projectEventsCollectionDescriptor).list()).toHaveLength(1);

      harness.setOnline(true);
      upgraded.reconnect();
      await upgraded.ready;
      expect(upgraded.getCollection(documentsCollectionDescriptor).get(documentId)?.projectId).toBe(
        null,
      );
      expect(upgraded.getCollection(projectEventsCollectionDescriptor).list()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "name", fromValue: null, toValue: "Payments" }),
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
      const session3 = openWorkspaceSyncSession({
        workspaceId: "ws-restart",
        serviceOrigin: "https://api.test",
        getToken: () => "tok-alice",
        collections: [itemsDescriptor],
        indexedDB: idb,
        broadcastChannel: null,
        reconnectBaseDelayMs: 25,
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

  it("re-fetches streamed full snapshot with open entities before closed and progress callbacks when cursor exceeds 30d retention", async () => {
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

      // Reopen client with stale cursor seq=1: must automatically fetch streamed snapshot, open before closed!
      const progressEvents: WorkspaceSyncProgress[] = [];
      const observedDuringOpenPhase: string[] = [];
      const session2 = openWorkspaceSyncSession({
        workspaceId: "ws-snap",
        serviceOrigin: "https://api.test",
        getToken: () => "tok-alice",
        collections: [itemsDescriptor],
        indexedDB: idb,
        broadcastChannel: null,
        onProgress: (progress) => {
          progressEvents.push(progress);
          if (progress.phase === "open") {
            const col = session2.getCollection(itemsDescriptor);
            observedDuringOpenPhase.push(
              ...col
                .list()
                .filter((i) => !i.closed)
                .map((i) => i.id),
            );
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
          { loaded: 1, total: 3, phase: "open" },
          { loaded: 2, total: 3, phase: "open" },
          { loaded: 3, total: 3, phase: "closed" },
        ]);
        expect(observedDuringOpenPhase).toContain("open-1");
        expect(observedDuringOpenPhase).toContain("open-2");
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
