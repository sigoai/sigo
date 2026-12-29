import { encodeHibernationRPCEvent, HibernationPlugin } from "@orpc/server/hibernation";
import { RPCHandler as WebSocketRPCHandler } from "@orpc/server/websocket";
import { openNodeSqliteStore, type NamespaceMigrationSet } from "@sigo/sqlite-store";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { WORKSPACE_SYNC_CONTRACT_VERSION } from "../contract/sync-contract-version.ts";
import {
  buildInitialSyncEvents,
  createWorkspaceSyncAdapter,
  WorkspaceStoreKernel,
  workspaceSyncRouter,
  type WorkspaceContentModule,
  syncChangeFor,
} from "../server.ts";
import {
  defineWorkspaceCollection,
  openWorkspaceSyncSession,
  type WorkspaceSyncCollectionDescriptor,
  type WorkspaceSyncWebSocket,
} from "./workspace-sync-client.ts";

const itemSchema = z.object({
  id: z.string(),
  number: z.number().int().nullable(),
  identifier: z.string().nullable(),
  title: z.string(),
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
          title TEXT NOT NULL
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
        const input = z.object({ id: z.string(), title: z.string() }).parse(rawPayload);
        const number = ctx.nextCounter("item_number");
        ctx.tx.run(
          "INSERT INTO itm_rows (id, number, title) VALUES (?, ?, ?)",
          input.id,
          number,
          input.title,
        );
        const item: TestItem = {
          id: input.id,
          number,
          identifier: `${ctx.workspaceKey}-${String(number)}`,
          title: input.title,
        };
        ctx.emitChange({
          collection: "items",
          op: "upsert",
          entityId: item.id,
          payload: item,
        });
        return { item };
      },
    },
    readSnapshot: (tx, workspaceKey) => [
      {
        collection: "items",
        items: tx.all("SELECT id, number, title FROM itm_rows ORDER BY number ASC").map((row) => ({
          id: row["id"],
          number: row["number"],
          identifier: `${workspaceKey}-${String(row["number"])}`,
          title: row["title"],
        })),
      },
    ],
  };
}

interface PairedSocket extends WorkspaceSyncWebSocket {
  dispatchIncoming(data: string): void;
  simulateRemoteClose(code?: number, reason?: string): void;
}

function createInMemorySocketPair(): { client: PairedSocket; server: PairedSocket } {
  const makeSide = (peer: () => PairedSocket): PairedSocket => {
    const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
    let state = 1; // OPEN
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

describe("WorkspaceSyncClient", () => {
  it("applies optimistic inserts immediately with pending number, backfills on confirm, and broadcasts to peer client", async () => {
    const store = openNodeSqliteStore(":memory:");
    try {
      const serverSockets = new Map<
        string,
        { ws: PairedSocket; accountId: string; syncStreamId: string | null }
      >();

      const kernel = new WorkspaceStoreKernel({
        store,
        modules: [createItemsModule()],
        onBroadcastChanges: (changes, excludeSocketId) => {
          for (const [socketId, entry] of serverSockets) {
            if (socketId === excludeSocketId || !entry.syncStreamId) continue;
            for (const stored of changes) {
              const change = syncChangeFor(stored, entry.accountId);
              entry.ws.send(
                encodeHibernationRPCEvent(entry.syncStreamId, {
                  type: "delta",
                  recoveryGeneration: 1,
                  change,
                }),
              );
            }
          }
        },
      });

      await kernel.applyRosterSnapshot(
        {
          workspaceId: "ws-1",
          workspaceKey: "PAY",
          rosterVersion: 1,
          deletedAt: null,
          members: [
            { accountId: "alice", role: "owner" },
            { accountId: "bob", role: "member" },
          ],
        },
        { init: true },
      );

      const wsHandler = new WebSocketRPCHandler(workspaceSyncRouter, {
        plugins: [new HibernationPlugin()],
      });

      let socketSeq = 0;
      const connectAs = (accountId: string) => async (): Promise<WorkspaceSyncWebSocket> => {
        const socketId = `sock-${String(++socketSeq)}`;
        const { client, server } = createInMemorySocketPair();
        const entry = { ws: server, accountId, syncStreamId: null as string | null };
        serverSockets.set(socketId, entry);
        server.addEventListener("message", (event) => {
          const data = (event as { data: string }).data;
          void wsHandler.message(server, data, {
            context: {
              recoveryGeneration: 1,
              kernel,
              accountId,
              socketId,
              adapter: createWorkspaceSyncAdapter(WORKSPACE_SYNC_CONTRACT_VERSION, []),
              onSyncStreamOpened: (streamId, initial) => {
                entry.syncStreamId = streamId;
                for (const ev of buildInitialSyncEvents(initial)) {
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

      const sessionA = openWorkspaceSyncSession({
        workspaceId: "ws-1",
        serviceOrigin: "https://api.test",
        getToken: () => "tok-alice",
        collections: [itemsDescriptor],
        connectWebSocket: connectAs("alice"),
      });
      const sessionB = openWorkspaceSyncSession({
        workspaceId: "ws-1",
        serviceOrigin: "https://api.test",
        getToken: () => "tok-bob",
        collections: [itemsDescriptor],
        connectWebSocket: connectAs("bob"),
      });

      try {
        await Promise.all([sessionA.ready, sessionB.ready]);

        const itemsA = sessionA.getCollection(itemsDescriptor);
        const itemsB = sessionB.getCollection(itemsDescriptor);
        expect(itemsA.list()).toEqual([]);
        expect(itemsB.list()).toEqual([]);

        // Send mutation with optimistic insert: visible synchronously with pending number before server responds.
        const mutationPromise = sessionA.mutate({
          mutationId: "mut-1",
          type: "items.create",
          payload: { id: "item-1", title: "First item" },
          optimistic: [
            {
              collection: "items",
              op: "upsert",
              item: { id: "item-1", number: null, identifier: null, title: "First item" },
            },
          ],
        });

        // Synchronously visible on Client A with pending number.
        expect(itemsA.get("item-1")).toEqual({
          id: "item-1",
          number: null,
          identifier: null,
          title: "First item",
        });

        const ack = await mutationPromise;
        expect(ack.seq).toBe(1);

        // Confirmed on Client A with server-assigned PAY-1.
        expect(itemsA.get("item-1")).toEqual({
          id: "item-1",
          number: 1,
          identifier: "PAY-1",
          title: "First item",
        });

        // Received on Client B via broadcast without pulling.
        await expect
          .poll(() => itemsB.get("item-1"))
          .toEqual({
            id: "item-1",
            number: 1,
            identifier: "PAY-1",
            title: "First item",
          });

        // Optimistic rollback when a mutation is rejected by the server (unknown mutation type).
        const rejectedPromise = sessionA.mutate({
          mutationId: "mut-bad",
          type: "items.unknown",
          payload: {},
          optimistic: [
            {
              collection: "items",
              op: "upsert",
              item: { id: "item-bad", number: null, identifier: null, title: "Will roll back" },
            },
          ],
        });
        expect(itemsA.get("item-bad")?.title).toBe("Will roll back");
        await expect(rejectedPromise).rejects.toThrow(/Unknown mutation type/i);
        expect(itemsA.get("item-bad")).toBeUndefined();

        // Removing Bob closes his socket with 4403 and clears his local replica.
        let revokedReason = "";
        const revokeWatcher = new Promise<void>((resolve) => {
          const check = () => {
            if (sessionB.getStatus() === "revoked") resolve();
          };
          sessionB.subscribe(check);
        });
        for (const [, entry] of serverSockets) {
          if (entry.accountId === "bob") {
            entry.ws.close(4403, "member_removed");
          }
        }
        await revokeWatcher;
        revokedReason = sessionB.getStatus();
        expect(revokedReason).toBe("revoked");
        expect(itemsB.list()).toEqual([]);
      } finally {
        sessionA.close();
        sessionB.close();
      }
    } finally {
      store.close();
    }
  });
});
