import "fake-indexeddb/auto";
import { RPCHandler as FetchRPCHandler } from "@orpc/server/fetch";
import { encodeHibernationRPCEvent, HibernationPlugin } from "@orpc/server/hibernation";
import { RPCHandler as WebSocketRPCHandler } from "@orpc/server/websocket";
import {
  openNodeSqliteStore,
  type NamespaceMigrationSet,
  type SqliteStore,
} from "@sigo/sqlite-store";
import { z } from "zod";

import { WORKSPACE_SYNC_CONTRACT_VERSION } from "../../contract/sync-contract-version.ts";
import {
  buildInitialSyncEvents,
  createWorkspaceSyncAdapter,
  WorkspaceStoreError,
  WorkspaceStoreKernel,
  workspaceSyncRouter,
  type WorkspaceContentModule,
  syncChangeFor,
} from "../../server.ts";
import { workspaceSyncRpcBasePath } from "../../sync-contract.ts";
import {
  defineWorkspaceCollection,
  type WorkspaceSyncCollectionDescriptor,
  type WorkspaceSyncConnectWebSocket,
  type WorkspaceSyncWebSocket,
} from "../workspace-sync-client.ts";

const adapter = createWorkspaceSyncAdapter(WORKSPACE_SYNC_CONTRACT_VERSION, []);

// Shared harness for the Workspace sync offline, persistence, rollback, snapshot, and multi-tab specs.

const itemSchema: z.ZodObject<{
  id: z.ZodString;
  number: z.ZodNullable<z.ZodNumber>;
  identifier: z.ZodNullable<z.ZodString>;
  title: z.ZodString;
  closed: z.ZodBoolean;
}> = z.object({
  id: z.string(),
  number: z.number().int().nullable(),
  identifier: z.string().nullable(),
  title: z.string(),
  closed: z.boolean(),
});
type TestItem = z.infer<typeof itemSchema>;

export const itemsDescriptor: WorkspaceSyncCollectionDescriptor<TestItem> =
  defineWorkspaceCollection({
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

export function createItemsModule(): WorkspaceContentModule {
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
      return [{ collection: "items", items: rows.map(mapRow) }];
    },
  };
}

interface PairedSocket extends WorkspaceSyncWebSocket {
  dispatchIncoming(data: string): void;
  simulateRemoteClose(code?: number, reason?: string): void;
}

export function createInMemorySocketPair(): { client: PairedSocket; server: PairedSocket } {
  const makeSide = (peer: () => PairedSocket): PairedSocket => {
    const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
    let state: 0 | 1 | 2 | 3 = 1;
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

export interface TestHarness {
  readonly store: SqliteStore;
  readonly kernel: WorkspaceStoreKernel;
  readonly sentMutationCounts: Map<string, number>;
  connectAs(accountId: string): WorkspaceSyncConnectWebSocket;
  fetchAs(accountId: string): typeof globalThis.fetch;
  setOnline(next: boolean): void;
  dropNextAck(): void;
  advanceTime(ms: number): void;
  close(): void;
}

export function createTestHarness(options?: {
  readonly recoveryGeneration?: number;
  readonly snapshotChunkSize?: number;
  readonly modules?: readonly WorkspaceContentModule[];
}): TestHarness {
  const recoveryGeneration = options?.recoveryGeneration ?? 1;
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
        for (const stored of changes) {
          const change = syncChangeFor(stored, entry.accountId);
          entry.ws.send(
            encodeHibernationRPCEvent(entry.syncStreamId, {
              type: "delta",
              recoveryGeneration,
              change,
            }),
          );
        }
      }
    },
    onBroadcastRosterUpdated: (accountId, event) => {
      for (const [, entry] of serverSockets) {
        if (entry.accountId !== accountId || !entry.syncStreamId) continue;
        entry.ws.send(
          encodeHibernationRPCEvent(entry.syncStreamId, {
            type: "roster_updated",
            recoveryGeneration,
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
    return async (url: string): Promise<WorkspaceSyncWebSocket> => {
      if (new URL(url).searchParams.get("recoveryGeneration") !== String(recoveryGeneration))
        throw new Error("Workspace changed");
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
            recoveryGeneration,
            kernel,
            accountId,
            socketId,
            adapter,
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
      if (new URL(req.url).pathname.endsWith("/recovery"))
        return kernel.getMemberRole(accountId)
          ? Response.json({ version: 1, phase: "open", recoveryGeneration })
          : new Response(null, { status: 404 });
      const workspaceId = kernel.getWorkspaceId() ?? "ws-1";
      const result = await httpHandler.handle(req, {
        prefix: workspaceSyncRpcBasePath(workspaceId),
        context: { kernel, accountId, adapter, recoveryGeneration },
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
