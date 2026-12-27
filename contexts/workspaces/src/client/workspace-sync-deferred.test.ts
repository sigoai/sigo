import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";

import type { WorkspaceContentModule } from "../server.ts";
import { createTestHarness, itemsDescriptor } from "./testing/workspace-sync-harness.ts";
import {
  defineWorkspaceCollection,
  openWorkspaceSyncSession,
  type OpenWorkspaceSyncSessionOptions,
  type WorkspaceSyncConnectWebSocket,
  type WorkspaceSyncProgress,
} from "./workspace-sync-client.ts";

// Collections that a first view does not need arrive after it is ready (ADR-0112).

const notesDescriptor = defineWorkspaceCollection({
  name: "notes",
  schema: z.object({ id: z.string(), text: z.string() }),
  getKey: (note) => note.id,
  // The first word of a note names the item it is about.
  partitionOf: (note) => note.text.split(" ")[0],
});

function createNotesModule(): WorkspaceContentModule {
  return {
    name: "notes",
    migrations: {
      namespace: "notes",
      prefix: "nte_",
      migrations: [
        {
          version: 1,
          name: "create",
          sql: "CREATE TABLE nte_rows (id TEXT PRIMARY KEY, text TEXT NOT NULL);",
        },
      ],
    },
    mutations: {
      "notes.write": (ctx, payload) => {
        const note = z.object({ id: z.string(), text: z.string() }).parse(payload);
        ctx.tx.run("INSERT OR REPLACE INTO nte_rows (id, text) VALUES (?, ?)", note.id, note.text);
        ctx.emitChange({ collection: "notes", op: "upsert", entityId: note.id, payload: note });
        return null;
      },
      "notes.delete": (ctx, payload) => {
        const { id } = z.object({ id: z.string() }).parse(payload);
        ctx.tx.run("DELETE FROM nte_rows WHERE id = ?", id);
        ctx.emitChange({ collection: "notes", op: "delete", entityId: id, payload: null });
        return null;
      },
    },
    readDeferredSnapshot: (tx) => [
      { collection: "notes", items: tx.all("SELECT id, text FROM nte_rows") },
    ],
  };
}

async function openWorkspace() {
  // One row per frame, so the stream can stop between any two of them.
  const harness = createTestHarness({ snapshotChunkSize: 1, modules: [createNotesModule()] });
  onTestFinished(() => harness.close());
  await harness.kernel.applyRosterSnapshot(
    {
      workspaceId: "ws",
      workspaceKey: "WS",
      rosterVersion: 1,
      deletedAt: null,
      members: [{ accountId: "alice", role: "owner" }],
    },
    { init: true },
  );
  const write = (type: string, payload: unknown) =>
    harness.kernel.executeMutation({
      accountId: "alice",
      mutationId: crypto.randomUUID(),
      type,
      payload,
    });
  await write("items.create", { id: "item", title: "Item" });
  await write("notes.write", { id: "n1", text: "one" });
  await write("notes.write", { id: "n2", text: "two" });
  const indexedDB = new IDBFactory();
  const open = (options: Partial<OpenWorkspaceSyncSessionOptions> = {}) => {
    const session = openWorkspaceSyncSession({
      workspaceId: "ws",
      serviceOrigin: "https://api.test",
      getToken: () => "tok-alice",
      collections: [itemsDescriptor, notesDescriptor],
      indexedDB,
      broadcastChannel: null,
      reconnectBaseDelayMs: 10,
      connectWebSocket: harness.connectAs("alice"),
      fetch: harness.fetchAs("alice"),
      ...options,
    });
    onTestFinished(() => session.close());
    return {
      session,
      items: () => session.getCollection(itemsDescriptor).list().length,
      notes: () =>
        session
          .getCollection(notesDescriptor)
          .list()
          .map(({ text }) => text),
    };
  };
  return { harness, indexedDB, write, open };
}

/** Delivers the first note and holds back everything after it until `release`. */
function holdAfterFirstNote(connect: WorkspaceSyncConnectWebSocket) {
  const held: (() => void)[] = [];
  let holding = true;
  const connectWebSocket: WorkspaceSyncConnectWebSocket = async (...args) => {
    const socket = await connect(...args);
    const target = socket as typeof socket & { dispatchIncoming(data: string): void };
    const deliver = target.dispatchIncoming.bind(target);
    let stopped = false;
    target.dispatchIncoming = (data) => {
      if (stopped && holding) held.push(() => deliver(data));
      else deliver(data);
      if (data.includes("snapshot_chunk") && data.includes('"notes"')) stopped = true;
    };
    return socket;
  };
  return {
    connectWebSocket,
    release: () => {
      holding = false;
      for (const deliver of held.splice(0)) deliver();
    },
  };
}

it("is ready before the deferred rows arrive, and counts only what it waited for", async () => {
  const f = await openWorkspace();
  const progress: WorkspaceSyncProgress[] = [];
  const gate = holdAfterFirstNote(f.harness.connectAs("alice"));
  const view = f.open({
    connectWebSocket: gate.connectWebSocket,
    onProgress: (next) => progress.push(next),
  });

  await view.session.ready;
  expect(view.items()).toBe(1);
  expect(view.session.getRole()).toBe("owner");
  expect(view.session.getStatus()).toBe("connecting");
  expect(progress).toEqual([
    { loaded: 0, total: 1 },
    { loaded: 1, total: 1 },
  ]);

  gate.release();
  await expect.poll(() => view.session.getStatus()).toBe("synced");
  expect(view.notes()).toEqual(["one", "two"]);
});

it("keeps the first view after a stop halfway, and loads the rest from the start", async () => {
  const f = await openWorkspace();
  const gate = holdAfterFirstNote(f.harness.connectAs("alice"));
  const first = f.open({ connectWebSocket: gate.connectWebSocket });
  await first.session.ready;
  await expect.poll(first.notes).toEqual(["one"]);
  first.session.close();

  f.harness.setOnline(false);
  const offline = f.open();
  await offline.session.localReady;
  expect(offline.items()).toBe(1);
  f.harness.setOnline(true);
  await offline.session.ready;
  await expect.poll(offline.notes).toEqual(["one", "two"]);
  offline.session.close();
});

it("reads the stored rows back after the first view, with later changes", async () => {
  const f = await openWorkspace();
  const first = f.open();
  await expect.poll(() => first.session.getStatus()).toBe("synced");
  await f.write("notes.write", { id: "n2", text: "two, edited" });
  await expect.poll(first.notes).toContain("two, edited");
  await first.session.waitForOutboxIdle();
  first.session.close();

  f.harness.setOnline(false);
  const cached = f.open();
  await cached.session.localReady;
  expect(cached.items()).toBe(1);
  expect(cached.notes()).toEqual([]);
  await expect.poll(cached.notes).toEqual(["one", "two, edited"]);
});

it("does not let stored rows cover a change that arrives while they load", async () => {
  const f = await openWorkspace();
  const listeners = new Set<(event: { readonly data: unknown }) => void>();
  const leader = f.open({
    broadcastChannel: () => ({
      postMessage: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      close: () => undefined,
    }),
  });
  await expect.poll(() => leader.session.getStatus()).toBe("synced");
  await leader.session.waitForOutboxIdle();
  const follower = f.open({
    broadcastChannel: () => ({
      postMessage: () => undefined,
      addEventListener: (_type, listener) => listeners.add(listener),
      removeEventListener: (_type, listener) => listeners.delete(listener),
      close: () => undefined,
    }),
  });
  await expect.poll(follower.notes).toEqual(["one", "two"]);
  await expect.poll(() => follower.session.isLeader()).toBe(false);
  const send = (data: unknown) => {
    for (const listener of listeners) listener({ data });
  };

  // The leader stored a snapshot; its next change arrives after the reload began.
  let changed = false;
  const stop = follower.session.subscribe(() => {
    if (changed) return;
    changed = true;
    queueMicrotask(() =>
      send({
        type: "delta_applied",
        senderId: "leader",
        seq: 4,
        change: {
          seq: 4,
          collection: "notes",
          op: "upsert",
          entityId: "n1",
          payload: { id: "n1", text: "one, newer" },
          actorAccountId: "alice",
          createdAt: 1,
        },
      }),
    );
  });
  send({ type: "snapshot_applied", senderId: "leader", seq: 3, scopeKey: "WS", role: "owner" });
  await expect.poll(() => changed).toBe(true);
  stop();
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(follower.notes().toSorted()).toEqual(["one, newer", "two"]);
});

it("asks the Service for everything again when a stored row cannot be read", async () => {
  const f = await openWorkspace();
  const first = f.open();
  await expect.poll(() => first.session.getStatus()).toBe("synced");
  await first.session.waitForOutboxIdle();
  first.session.close();

  const [replica] = await f.indexedDB.databases();
  const db = await new Promise<IDBDatabase>((resolve) => {
    const request = f.indexedDB.open(replica?.name ?? "");
    request.addEventListener("success", () => resolve(request.result));
  });
  const write = db.transaction("meta", "readwrite");
  write
    .objectStore("meta")
    .put({ key: "deferred:0", collection: "notes", items: [{ id: "n1", text: 1 }] });
  await new Promise((resolve) => write.addEventListener("complete", resolve));
  db.close();

  const problems: unknown[] = [];
  const second = f.open({
    onProtocolError: ({ source, collection, entityId }) =>
      problems.push({ source, collection, entityId }),
  });
  await second.session.localReady;
  expect(second.items()).toBe(1);
  await expect.poll(() => second.notes().toSorted()).toEqual(["one", "two"]);
  expect(problems).toEqual([{ source: "replica", collection: "notes", entityId: "n1" }]);
  await expect.poll(() => second.session.getStatus()).toBe("synced");
});

/** Holds back every stored chunk that is read in the background. */
function holdBackgroundReads() {
  let release = () => undefined as void;
  const idle = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.stubGlobal("requestIdleCallback", (callback: () => void) => void idle.then(callback));
  onTestFinished(() => void vi.unstubAllGlobals());
  return () => release();
}

it("reads one part of the stored rows before the others, as it is now", async () => {
  const f = await openWorkspace();
  await f.write("notes.write", { id: "n3", text: "one more" });
  const first = f.open();
  await expect.poll(() => first.session.getStatus()).toBe("synced");
  await f.write("notes.write", { id: "n1", text: "one, edited" });
  await f.write("notes.write", { id: "n4", text: "one again" });
  await f.write("notes.write", { id: "n5", text: "one gone" });
  await f.write("notes.delete", { id: "n5" });
  await f.write("notes.delete", { id: "n3" });
  await expect.poll(() => first.notes().toSorted()).toEqual(["one again", "one, edited", "two"]);
  await first.session.waitForOutboxIdle();
  first.session.close();

  f.harness.setOnline(false);
  const release = holdBackgroundReads();
  const cached = f.open();
  await cached.session.loadPartition({ partition: "one", collections: [notesDescriptor] });
  expect(cached.notes()).toEqual(["one again"]);

  // A page that opens on this part has it from its first frame.
  const linked = f.open({
    startAt: ({ items }) => ({
      partition: items?.length === 1 ? "one" : "",
      collections: [notesDescriptor],
    }),
  });
  await linked.session.localReady;
  expect(linked.notes()).toEqual(["one again"]);

  release();
  await expect.poll(() => cached.notes().toSorted()).toEqual(["one again", "one, edited", "two"]);
  await cached.session.loadPartition({ partition: "two", collections: [notesDescriptor] });
});

it("knows a part that is not on this device once the Service has sent everything", async () => {
  const f = await openWorkspace();
  const gate = holdAfterFirstNote(f.harness.connectAs("alice"));
  const view = f.open({ connectWebSocket: gate.connectWebSocket });
  let known: string[] | undefined;
  void view.session.loadPartition({ partition: "two", collections: [notesDescriptor] }).then(() => {
    known = view.notes();
  });
  await view.session.ready;
  await expect.poll(view.notes).toEqual(["one"]);
  expect(known).toBeUndefined();
  gate.release();
  await expect.poll(() => known).toEqual(["one", "two"]);
});
