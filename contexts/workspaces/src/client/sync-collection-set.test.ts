import "fake-indexeddb/auto";
import { EventEmitter, on } from "node:events";

import {
  defineSyncCollection,
  getInternalTanStackCollection,
  isSyncCollectionReady,
  openSyncSession,
  syncEventSchema,
  type SyncEvent,
  type SyncRpcClient,
  type SyncSession,
  type SyncTransport,
} from "@sigo/sync-client";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

const rowSchema = z.object({ id: z.string(), title: z.string(), members: z.array(z.string()) });
type Row = z.infer<typeof rowSchema>;
const descriptor = defineSyncCollection({
  name: "test-rows",
  schema: rowSchema,
  getKey: (row) => row.id,
});
const rowId = "row-1";
const sessions: SyncSession[] = [];

afterEach(() => {
  for (const session of sessions.splice(0)) session.close();
});

type Mutate = SyncRpcClient["mutate"];

function createTestServer(members: string[], mutate: Mutate) {
  let row: Row = { id: rowId, title: "Initial", members };
  let seq = 1;
  let online = true;
  const events = new EventEmitter();
  const connections = new Set<{ close(): void }>();
  const httpClient = { query: async () => ({ result: null }), mutate };
  const transport: SyncTransport = {
    async connect() {
      if (!online) throw new Error("Offline");
      const controller = new AbortController();
      const socket = Object.assign(new EventTarget(), {
        readyState: 1,
        send() {},
        close() {
          controller.abort();
          connections.delete(socket);
          socket.dispatchEvent(new Event("close"));
        },
      });
      connections.add(socket);
      return {
        socket,
        client: {
          ...httpClient,
          async *sync() {
            const incoming = on(events, "delta", { signal: controller.signal });
            try {
              yield { type: "snapshot_start", seq, totalCount: 1 };
              yield { type: "snapshot_chunk", collection: descriptor.name, items: [row] };
              yield { type: "snapshot_end", seq };
              yield { type: "caught_up", seq };
              for await (const [event] of incoming) {
                yield event;
              }
            } finally {
              await incoming.return?.();
            }
          },
        },
      };
    },
    createHttpClient: () => httpClient,
    decodeEvent(raw) {
      return syncEventSchema.safeParse(raw).data;
    },
  };
  return {
    transport,
    setOnline(value: boolean) {
      online = value;
      if (!value) {
        for (const socket of connections) socket.close();
      }
    },
    change(fields: Partial<Row>) {
      row = { ...row, ...fields };
      seq += 1;
      const event: SyncEvent = {
        type: "delta",
        change: {
          seq,
          collection: descriptor.name,
          op: "upsert",
          entityId: row.id,
          payload: row,
          actorAccountId: "test-account",
          createdAt: 0,
        },
      };
      events.emit("delta", event);
      return event.change;
    },
  };
}

function openSession(
  transport: SyncTransport,
  indexedDB: IDBFactory | null = null,
  autoReconnect = false,
) {
  const session = openSyncSession({
    scope: {
      serviceOrigin: "https://api.test",
      accountId: "test-account",
      kind: "fixture",
      id: "collection-set",
    },
    transport,
    collections: [descriptor],
    indexedDB,
    broadcastChannel: indexedDB ? undefined : null,
    autoReconnect,
    reconnectBaseDelayMs: 25,
    permanentRejectionCodes: new Set(["REJECTED"]),
  });
  sessions.push(session);
  return session;
}

function editMembers(
  session: SyncSession,
  mutationId: string,
  changes: { add?: string[]; remove?: string[] },
) {
  return session.mutate({
    mutationId,
    type: "fixture.members",
    payload: changes,
    optimistic: [
      { collection: descriptor.name, op: "set", id: rowId, field: "members", ...changes },
    ],
  });
}

it.each(["ends", "fails"])("leaves synced status when only the live stream %s", async (ending) => {
  const { transport } = createTestServer([], async () => {
    throw new Error("No mutation expected");
  });
  let attempts = 0;
  const session = openSession(
    {
      ...transport,
      async connect(signal) {
        const { socket, client } = await transport.connect(signal);
        if (++attempts > 1) return { socket, client };
        return {
          socket,
          client: {
            ...client,
            async *sync() {
              yield { type: "caught_up", seq: 1 };
              if (ending === "fails") throw new Error("Stream interrupted");
            },
          },
        };
      },
    },
    null,
    true,
  );
  const statuses = new Set<string>();
  session.subscribe(() => statuses.add(session.getStatus()));
  await session.ready;
  await expect.poll(() => attempts).toBe(2);
  await expect.poll(() => session.getStatus()).toBe("synced");
  expect(statuses.has("disconnected")).toBe(true);
});

describe("Sync client optimistic set changes", () => {
  it.each([
    { initial: [], changes: { add: ["A", "A"] }, remote: ["B"], pending: ["B", "A"] },
    { initial: ["A"], changes: { remove: ["A"] }, remote: ["A", "B"], pending: ["B"] },
  ])(
    "rebases a pending set change onto incoming rows and rolls it back on rejection ($changes)",
    async ({ initial, changes, remote, pending }) => {
      const response = Promise.withResolvers<Awaited<ReturnType<Mutate>>>();
      const server = createTestServer(initial, () => response.promise);
      const session = openSession(server.transport);
      await session.ready;
      const rows = session.getCollection(descriptor);
      const rejected = editMembers(session, "edit-members", changes);
      void rejected.catch(() => undefined);
      await expect.poll(() => session.getPendingCount()).toBe(1);
      const change = server.change({ members: remote, title: "Remote title" });
      await expect.poll(() => session.getSeq()).toBe(change.seq);
      expect(rows.get(rowId)).toEqual({ id: rowId, title: "Remote title", members: pending });

      response.reject(Object.assign(new Error("Rejected fixture mutation"), { code: "REJECTED" }));
      await expect(rejected).rejects.toMatchObject({ code: "REJECTED" });
      expect(rows.get(rowId)).toEqual({ id: rowId, title: "Remote title", members: remote });
    },
  );

  it("opens the collection mirror on an optimistic cached replica and follows remote changes and rollback", async () => {
    const response = Promise.withResolvers<Awaited<ReturnType<Mutate>>>();
    const server = createTestServer(["Initial member"], () => response.promise);
    const db = new IDBFactory();
    const first = openSession(server.transport, db);
    await first.ready;
    server.setOnline(false);
    await expect.poll(() => first.getStatus()).toBe("disconnected");
    const queued = editMembers(first, "cached-members", { add: ["Pending member"] });
    void queued.catch(() => undefined);
    await expect.poll(() => first.getPendingCount()).toBe(1);
    first.close();

    const restarted = openSession(server.transport, db);
    await restarted.localReady;
    const rows = restarted.getCollection(descriptor);
    const cached = { id: rowId, title: "Initial", members: ["Initial member", "Pending member"] };
    expect(isSyncCollectionReady(rows)).toBe(true);
    expect(rows.get(rowId)).toEqual(cached);
    const mirror = getInternalTanStackCollection(rows);
    if (!mirror) throw new Error("Expected a collection mirror.");
    expect(mirror.isReady()).toBe(true);
    expect(mirror.get(rowId)).toMatchObject(cached);

    const observed: unknown[] = [];
    const subscription = mirror.subscribeChanges(() => observed.push(mirror.get(rowId)));
    try {
      server.setOnline(true);
      await expect.poll(() => restarted.isLeader()).toBe(true);
      restarted.reconnect();
      await restarted.ready;
      const remote = { id: rowId, title: "Remote title", members: ["Remote member"] };
      const delta = server.change(remote);
      await expect.poll(() => restarted.getSeq()).toBe(delta.seq);
      const rebased = { ...remote, members: ["Remote member", "Pending member"] };
      expect(rows.get(rowId)).toEqual(rebased);
      await expect.poll(() => observed.at(-1)).toMatchObject(rebased);
      response.reject(Object.assign(new Error("Rejected fixture mutation"), { code: "REJECTED" }));
      await expect.poll(() => rows.get(rowId)).toEqual(remote);
      await expect.poll(() => observed.at(-1)).toMatchObject(remote);
      expect(mirror.get(rowId)).toMatchObject(remote);
    } finally {
      subscription.unsubscribe();
    }
  });

  it("restores mixed pending operations in FIFO order and settles them across tabs after a retry", async () => {
    const fieldsByMutation = new Map<string, Partial<Row>>([
      ["add-a", { members: ["B", "A"] }],
      ["patch-row", { title: "Patched", members: ["A", "C"] }],
      ["remove-a-add-d", { members: ["C", "D"] }],
    ]);
    const received: string[] = [];
    const committed = new Map<string, Awaited<ReturnType<Mutate>>>();
    const server = createTestServer(["B"], async ({ mutationId }) => {
      received.push(mutationId);
      const prior = committed.get(mutationId);
      if (prior) return { ...prior, deduplicated: true };
      const fields = fieldsByMutation.get(mutationId);
      if (!fields) throw new Error("Unexpected fixture mutation");
      const change = server.change(fields);
      const ack = {
        mutationId,
        seq: change.seq,
        result: null,
        changes: [change],
        deduplicated: false,
      };
      committed.set(mutationId, ack);
      if (mutationId === "add-a") throw new Error("Lost acknowledgement");
      return ack;
    });
    const db = new IDBFactory();
    const first = openSession(server.transport, db);
    await first.ready;
    const second = openSession(server.transport, db);
    await second.ready;
    expect(second.isLeader()).toBe(false);

    server.setOnline(false);
    await expect.poll(() => first.getStatus()).toBe("disconnected");
    const pending = [
      editMembers(first, "add-a", { add: ["A"] }),
      first.mutate({
        mutationId: "patch-row",
        type: "fixture.patch",
        payload: { title: "Patched", members: ["A", "C"] },
        optimistic: [
          {
            collection: descriptor.name,
            op: "patch",
            id: rowId,
            patch: { title: "Patched", members: ["A", "C"] },
          },
        ],
      }),
      editMembers(first, "remove-a-add-d", { remove: ["A"], add: ["D"] }),
    ];
    const settled = Promise.allSettled(pending);
    const expected = { id: rowId, title: "Patched", members: ["C", "D"] };
    const readRow = (session: SyncSession) => session.getCollection(descriptor).get(rowId);
    expect(readRow(first)).toEqual(expected);
    await expect.poll(() => readRow(second)).toEqual(expected);
    await expect.poll(() => second.getPendingCount()).toBe(3);
    expect(received).toEqual([]);
    first.close();
    second.close();
    await settled;

    const restarted = openSession(server.transport, db);
    const peer = openSession(server.transport, db);
    await Promise.all([restarted.localReady, peer.localReady]);
    expect(readRow(restarted)).toEqual(expected);
    expect(readRow(peer)).toEqual(expected);
    const tabs = [restarted, peer];
    await expect.poll(() => tabs.filter((tab) => tab.isLeader())).toHaveLength(1);

    server.setOnline(true);
    const leader = tabs.find((tab) => tab.isLeader());
    if (!leader) throw new Error("Expected one leader tab");
    leader.reconnect();
    await expect.poll(() => received).toEqual(["add-a", "add-a", "patch-row", "remove-a-add-d"]);
    expect([...committed.keys()]).toEqual(["add-a", "patch-row", "remove-a-add-d"]);
    for (const tab of tabs) {
      await expect.poll(() => tab.getPendingCount()).toBe(0);
      expect(readRow(tab)).toEqual(expected);
    }
  });
});
