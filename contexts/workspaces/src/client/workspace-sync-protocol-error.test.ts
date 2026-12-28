import "fake-indexeddb/auto";
import type { SyncProtocolError } from "@sigo/sync-client";
import { IDBFactory } from "fake-indexeddb";
import { expect, it } from "vitest";

import { WORKSPACE_SYNC_CONTRACT_VERSION } from "../contract/sync-contract-version.ts";
import type { WorkspaceContentModule } from "../server.ts";
import { createTestHarness, itemsDescriptor } from "./testing/workspace-sync-harness.ts";
import {
  openWorkspaceSyncSession,
  type OpenWorkspaceSyncSessionOptions,
} from "./workspace-sync-client.ts";
import { createIndexedDbWorkspaceStorage } from "./workspace-sync-idb.ts";

// A mismatched row is a protocol error, never a shorter list (ADR-0090).

const serviceOrigin = "https://api.test";
const workspaceId = "ws-1";

/** Sends rows without the required `title`, like a Service that renamed the field. */
function brokenItemsModule(state: { broken: boolean }): WorkspaceContentModule {
  return {
    name: "broken-items",
    mutations: {
      "broken.touch": (ctx) => {
        ctx.emitChange({
          collection: "items",
          op: "upsert",
          entityId: "item-1",
          payload: { id: "item-1", number: 1, identifier: "PAY-1", closed: false },
        });
        return null;
      },
    },
    readSnapshot: () =>
      state.broken
        ? [{ collection: "items", items: [{ id: "item-9", number: 9, identifier: null }] }]
        : [],
  };
}

async function open(
  harness: ReturnType<typeof createTestHarness>,
  options: Partial<OpenWorkspaceSyncSessionOptions> = {},
) {
  await harness.kernel.applyRosterSnapshot({
    workspaceId,
    workspaceKey: "PAY",
    rosterVersion: 1,
    deletedAt: null,
    members: [
      { accountId: "alice", role: "owner" },
      { accountId: "bob", role: "member" },
    ],
  });
  const errors: SyncProtocolError[] = [];
  let connections = 0;
  const connect = harness.connectAs("alice");
  const session = openWorkspaceSyncSession({
    workspaceId,
    serviceOrigin,
    getToken: () => "tok-alice",
    collections: [itemsDescriptor],
    indexedDB: null,
    broadcastChannel: null,
    reconnectBaseDelayMs: 1,
    connectWebSocket: (...input) => {
      connections += 1;
      return connect(...input);
    },
    fetch: harness.fetchAs("alice"),
    onProtocolError: (error) => errors.push(error),
    ...options,
  });
  return { session, errors, connections: () => connections };
}

const createItem = (harness: ReturnType<typeof createTestHarness>, id: string) =>
  harness.kernel.executeMutation({
    accountId: "bob",
    mutationId: `create-${id}`,
    type: "items.create",
    payload: { id, title: `Title ${id}` },
  });

it("reports a broken live change, keeps the last valid row, and recovers on reconnect", async () => {
  const harness = createTestHarness({ modules: [brokenItemsModule({ broken: false })] });
  await harness.kernel.applyRosterSnapshot({
    workspaceId,
    workspaceKey: "PAY",
    rosterVersion: 1,
    deletedAt: null,
    members: [
      { accountId: "alice", role: "owner" },
      { accountId: "bob", role: "member" },
    ],
  });
  await createItem(harness, "item-1");
  const { session, errors, connections } = await open(harness);
  try {
    await session.ready;
    const items = session.getCollection(itemsDescriptor);
    const syncedSeq = session.getSeq();

    await harness.kernel.executeMutation({
      accountId: "bob",
      mutationId: "touch",
      type: "broken.touch",
      payload: null,
    });

    await expect.poll(() => session.getStatus()).toBe("error");
    expect(errors).toEqual([
      expect.objectContaining({
        source: "service",
        collection: "items",
        entityId: "item-1",
        path: "title",
        contractVersion: WORKSPACE_SYNC_CONTRACT_VERSION,
      }),
    ]);
    expect(items.list().map(({ title }) => title)).toEqual(["Title item-1"]);
    // The cursor stays before the unreadable change, and nothing retries it in a loop.
    expect(session.getSeq()).toBe(syncedSeq);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(connections()).toBe(1);

    // A change made now waits in the outbox instead of failing.
    const pending = session.mutate({
      mutationId: "rename",
      type: "items.update",
      payload: { id: "item-1", title: "Renamed" },
      optimistic: [{ op: "patch", collection: "items", id: "item-1", patch: { title: "Renamed" } }],
    });
    await expect.poll(() => session.getPendingCount()).toBe(1);
    expect(harness.sentMutationCounts.get("rename")).toBeUndefined();

    // The Service is fixed: its history no longer contains the bad change.
    harness.store.run(
      "DELETE FROM ws_changes WHERE entity_id = 'item-1' AND payload NOT LIKE '%title%'",
    );
    session.reconnect();
    await pending;
    await expect.poll(() => session.getStatus()).toBe("synced");
    expect(items.get("item-1")?.title).toBe("Renamed");
  } finally {
    session.close();
    harness.close();
  }
});

it("fails the first sync instead of presenting a snapshot with missing rows", async () => {
  const harness = createTestHarness({ modules: [brokenItemsModule({ broken: true })] });
  const { session, errors } = await open(harness);
  try {
    await expect(session.ready).rejects.toThrow("Invalid synced data in items at title");
    expect(session.getStatus()).toBe("error");
    expect(errors[0]).toMatchObject({ collection: "items", entityId: "item-9", path: "title" });
    expect(session.getSeq()).toBe(0);
  } finally {
    session.close();
    harness.close();
  }
});

it("reports damaged IndexedDB rows, keeps the readable ones, and reloads a full snapshot", async () => {
  const harness = createTestHarness();
  const indexedDB = new IDBFactory();
  const storage = createIndexedDbWorkspaceStorage({ serviceOrigin, workspaceId, indexedDB });
  await storage.saveSnapshot({
    seq: 1,
    workspaceKey: "PAY",
    role: "owner",
    collections: {
      items: [
        { id: "item-1", number: 1, identifier: "PAY-1", title: "Cached", closed: false },
        { id: "item-2", number: 2, identifier: "PAY-2", closed: false },
      ],
    },
  });
  await expect(
    storage.saveDelta({
      seq: 2,
      partition: null,
      change: {
        seq: 2,
        collection: "items",
        op: "upsert",
        entityId: "item-3",
        payload: "not a row",
        actorAccountId: null,
        createdAt: 1,
      },
    }),
  ).rejects.toThrow("Invalid synced data in items");
  storage.close();

  harness.setOnline(false);
  const { session, errors } = await open(harness, { indexedDB, autoReconnect: false });
  try {
    await session.localReady;
    expect(session.getStatus()).toBe("error");
    expect(errors).toEqual([
      expect.objectContaining({
        source: "replica",
        collection: "items",
        entityId: "item-2",
        path: "title",
      }),
    ]);
    const items = session.getCollection(itemsDescriptor);
    expect(items.list().map(({ title }) => title)).toEqual(["Cached"]);

    harness.setOnline(true);
    await createItem(harness, "item-2");
    session.reconnect();
    await expect.poll(() => session.getStatus()).toBe("synced");
    expect(items.list().map(({ title }) => title)).toEqual(["Title item-2"]);
  } finally {
    session.close();
    harness.close();
  }
});

it("reports a stored record that is not a row and an unreadable cursor", async () => {
  const indexedDB = new IDBFactory();
  const storage = createIndexedDbWorkspaceStorage({ serviceOrigin, workspaceId, indexedDB });
  await storage.saveSnapshot({ seq: 1, workspaceKey: "PAY", collections: { items: [] } });
  storage.close();

  const put = (store: string, value: unknown) =>
    new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(storage.dbName);
      request.addEventListener("error", () => reject(request.error ?? new Error("open failed")));
      request.addEventListener("success", () => {
        const tx = request.result.transaction(store, "readwrite");
        tx.objectStore(store).put(value);
        tx.addEventListener("complete", () => {
          request.result.close();
          resolve();
        });
      });
    });
  const load = async () => {
    const reader = createIndexedDbWorkspaceStorage({ serviceOrigin, workspaceId, indexedDB });
    try {
      return await reader.loadInitialState();
    } finally {
      reader.close();
    }
  };

  await put("rows", { pk: "items\0item-4", collection: "items", id: "item-4", item: "damaged" });
  expect((await load())?.invalidRows).toEqual([
    expect.objectContaining({ collection: "items", entityId: "item-4", path: "item" }),
  ]);

  await put("meta", { key: "state", workspaceKey: "PAY", seq: "damaged", updatedAt: 1 });
  expect(await load()).toMatchObject({ seq: 0, collections: {}, invalidRows: [{ path: "seq" }] });
});
