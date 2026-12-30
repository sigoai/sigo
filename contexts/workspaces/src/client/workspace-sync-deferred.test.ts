import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";

import type { WorkspaceContentModule } from "../server.ts";
import { createTestHarness, itemsDescriptor } from "./testing/workspace-sync-harness.ts";
import {
  definePartitionedWorkspaceCollection,
  openWorkspaceSyncSession,
  type OpenWorkspaceSyncSessionOptions,
  type WorkspaceSyncConnectWebSocket,
  type WorkspaceSyncProgress,
} from "./workspace-sync-client.ts";
import { createIndexedDbWorkspaceStorage } from "./workspace-sync-idb.ts";

// Collections that a first view does not need arrive after it is ready. They are stored on the device,
// and a session holds only the partitions that are open (ADR-0112).

const notesDescriptor = definePartitionedWorkspaceCollection({
  name: "notes",
  schema: z.object({ id: z.string(), text: z.string() }),
  getKey: (note) => note.id,
  // The first word of a note names the item it is about.
  partitionOf: (note) => note.text.split(" ")[0] ?? "",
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
      /** What the session holds of one partition, in no order. */
      notes: (partition: string) =>
        session
          .getPartition(partition)
          .getCollection(notesDescriptor)
          .list()
          .map(({ text }) => text)
          .toSorted(),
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
  const [one, two] = ["one", "two"].map((name) => view.session.getPartition(name));
  one?.open();
  two?.open();

  await view.session.ready;
  expect(view.items()).toBe(1);
  expect(view.session.getRole()).toBe("owner");
  expect(view.session.getStatus()).toBe("connecting");
  expect(progress).toEqual([
    { loaded: 0, total: 1 },
    { loaded: 1, total: 1 },
  ]);
  // What has arrived shows at once, but nobody may take it for everything.
  await expect.poll(() => view.notes("one")).toEqual(["one"]);
  expect([one?.isLoaded(), two?.isLoaded()]).toEqual([false, false]);

  gate.release();
  await expect.poll(() => [one?.isLoaded(), two?.isLoaded()]).toEqual([true, true]);
  expect(view.notes("two")).toEqual(["two"]);
  await expect.poll(() => view.session.getStatus()).toBe("synced");
});

it("keeps the first view after a stop halfway, and loads the rest from the start", async () => {
  const f = await openWorkspace();
  const gate = holdAfterFirstNote(f.harness.connectAs("alice"));
  const first = f.open({ connectWebSocket: gate.connectWebSocket });
  await first.session.ready;
  first.session.getPartition("one").open();
  await expect.poll(() => first.notes("one")).toEqual(["one"]);
  first.session.close();

  f.harness.setOnline(false);
  const second = f.open();
  await second.session.localReady;
  expect(second.items()).toBe(1);
  const two = second.session.getPartition("two");
  two.open();
  f.harness.setOnline(true);
  await expect.poll(two.isLoaded).toBe(true);
  expect(second.notes("two")).toEqual(["two"]);
});

it("holds only the rows of what is open, and has all of them offline", async () => {
  const f = await openWorkspace();
  const first = f.open();
  first.session.getPartition("one").open();
  await expect.poll(() => first.session.getStatus()).toBe("synced");
  await expect.poll(() => first.notes("one")).toEqual(["one"]);
  expect(first.notes("two")).toEqual([]);

  // Changes of a closed partition: a new row, an edit and a deletion.
  await f.write("notes.write", { id: "n2", text: "two, edited" });
  await f.write("notes.write", { id: "n3", text: "three" });
  await f.write("notes.write", { id: "n4", text: "three too" });
  await f.write("notes.delete", { id: "n3" });
  await f.write("notes.write", { id: "n5", text: "one more" });
  await expect.poll(() => first.notes("one")).toEqual(["one", "one more"]);
  expect([first.notes("two,"), first.notes("three")]).toEqual([[], []]);
  first.session.getPartition("three").open();
  await expect.poll(() => first.notes("three")).toEqual(["three too"]);
  await first.session.waitForOutboxIdle();
  first.session.close();

  f.harness.setOnline(false);
  const cached = f.open();
  await cached.session.localReady;
  expect(cached.items()).toBe(1);
  for (const [name, texts] of [
    ["one", ["one", "one more"]],
    ["two,", ["two, edited"]],
    ["three", ["three too"]],
    ["nothing", []],
  ] as const) {
    const partition = cached.session.getPartition(name);
    expect(partition.isLoaded()).toBe(false);
    partition.open();
    await expect.poll(partition.isLoaded).toBe(true);
    expect(cached.notes(name)).toEqual(texts);
  }
});

it("tells who has a partition open about its rows, and that they are loaded", async () => {
  const f = await openWorkspace();
  const view = f.open();
  await expect.poll(() => view.session.getStatus()).toBe("synced");
  const one = view.session.getPartition("one");
  const heard: unknown[] = [];
  const close = one.open(() => heard.push([one.isLoaded(), ...view.notes("one")]));
  await expect.poll(() => heard.at(-1)).toEqual([true, "one"]);
  await f.write("notes.write", { id: "n1", text: "one no more" });
  await f.write("notes.write", { id: "n3", text: "one more" });
  await expect.poll(() => heard.at(-1)).toEqual([true, "one more", "one no more"]);

  // Of two that have it open, one goes.
  const closeAgain = one.open();
  close();
  const before = heard.length;
  await f.write("notes.write", { id: "n4", text: "one last" });
  await expect.poll(() => view.notes("one")).toEqual(["one last", "one more", "one no more"]);
  expect(heard).toHaveLength(before);
  closeAgain();
});

it("lets go of a closed partition after a while, and reads it again when it is opened", async () => {
  const f = await openWorkspace();
  const view = f.open();
  await expect.poll(() => view.session.getStatus()).toBe("synced");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  const one = view.session.getPartition("one");
  const loaded = () => vi.waitFor(() => expect(one.isLoaded()).toBe(true), { interval: 1 });
  const close = one.open();
  await loaded();
  vi.advanceTimersByTime(60_000);
  expect(one.isLoaded()).toBe(true);

  close();
  vi.advanceTimersByTime(29_000);
  const reopened = one.open();
  expect([one.isLoaded(), ...view.notes("one")]).toEqual([true, "one"]);
  vi.advanceTimersByTime(60_000);
  expect(one.isLoaded()).toBe(true);
  reopened();
  vi.advanceTimersByTime(31_000);
  expect([one.isLoaded(), ...view.notes("one")]).toEqual([false]);

  one.open();
  await loaded();
  expect(view.notes("one")).toEqual(["one"]);
});

it("does not let stored rows cover a change that arrives while they are read", async () => {
  const f = await openWorkspace();
  const tabs = connectTabs();
  const leader = f.open({ broadcastChannel: tabs.channel });
  await expect.poll(() => leader.session.getStatus()).toBe("synced");
  await leader.session.waitForOutboxIdle();
  const follower = f.open({ broadcastChannel: tabs.channel });
  await expect.poll(() => follower.session.getStatus()).toBe("synced");
  expect(follower.session.isLeader()).toBe(false);

  const one = follower.session.getPartition("one");
  one.open();
  const change = { collection: "notes", actorAccountId: "alice", createdAt: 1 };
  const send = (seq: number, next: object) =>
    tabs.send({
      recoveryGeneration: 1,
      type: "delta_applied",
      senderId: "l",
      seq,
      change: { ...change, seq, ...next },
    });
  const newer = { id: "n1", text: "one newer" };
  const more = { id: "n9", text: "one more" };
  send(4, { op: "upsert", entityId: "n1", payload: newer });
  send(5, { op: "upsert", entityId: "n9", payload: more });
  tabs.send({
    recoveryGeneration: 0,
    type: "delta_applied",
    senderId: "l",
    seq: 99,
    change: { ...change, seq: 99, op: "delete", entityId: "n1", payload: null },
  });
  await expect.poll(one.isLoaded).toBe(true);
  expect(follower.session.getSeq()).toBe(5);
  expect(follower.notes("one")).toEqual(["one more", "one newer"]);
});

/** Tabs of one browser that share a channel. */
function connectTabs() {
  type Listener = (event: { readonly data: unknown }) => void;
  const tabs = new Set<Set<Listener>>();
  const deliver = (from: Set<Listener> | null, data: unknown) => {
    for (const tab of tabs) if (tab !== from) for (const listener of tab) listener({ data });
  };
  return {
    send: (data: unknown) => deliver(null, data),
    channel: () => {
      const own = new Set<Listener>();
      tabs.add(own);
      return {
        postMessage: (data: unknown) => queueMicrotask(() => deliver(own, data)),
        addEventListener: (_type: string, listener: Listener) => void own.add(listener),
        removeEventListener: (_type: string, listener: Listener) => void own.delete(listener),
        close: () => void tabs.delete(own),
      };
    },
  };
}

it("keeps two tabs live, each with what it has open", async () => {
  const f = await openWorkspace();
  const tabs = connectTabs();
  const leader = f.open({ broadcastChannel: tabs.channel });
  await expect.poll(() => leader.session.getStatus()).toBe("synced");
  const follower = f.open({ broadcastChannel: tabs.channel });
  await expect.poll(() => follower.session.getStatus()).toBe("synced");
  leader.session.getPartition("one").open();
  const two = follower.session.getPartition("two");
  two.open();
  await expect.poll(two.isLoaded).toBe(true);

  // From somebody else, for a partition that only the follower has open.
  await f.write("notes.write", { id: "n3", text: "two more" });
  await expect.poll(() => follower.notes("two")).toEqual(["two", "two more"]);
  expect(leader.notes("two")).toEqual([]);

  // From the follower, for a partition that only the leader has open, and one that nobody has.
  for (const text of ["one from there", "nobody looks"]) {
    const item = { id: text, text };
    await follower.session.mutate({
      mutationId: crypto.randomUUID(),
      type: "notes.write",
      payload: item,
      optimistic: [{ collection: "notes", op: "upsert", item }],
    });
  }
  await expect.poll(() => leader.notes("one")).toEqual(["one", "one from there"]);
  for (const { session, notes } of [leader, follower]) {
    session.getPartition("nobody").open();
    await expect.poll(() => notes("nobody")).toEqual(["nobody looks"]);
  }

  // The leader goes. The other one takes over and still knows everything.
  leader.session.close();
  await expect.poll(() => follower.session.isLeader(), { timeout: 5_000 }).toBe(true);
  await f.write("notes.write", { id: "n4", text: "two at last" });
  await expect.poll(() => follower.notes("two")).toEqual(["two", "two at last", "two more"]);
});

it("changes rows of a closed partition offline, and shows it when the partition opens", async () => {
  const f = await openWorkspace();
  await f.write("notes.write", { id: "n3", text: "one more" });
  const first = f.open();
  await expect.poll(() => first.session.getStatus()).toBe("synced");
  await first.session.waitForOutboxIdle();
  first.session.close();

  f.harness.setOnline(false);
  const change = (session: typeof first.session) => {
    void session
      .mutate({
        mutationId: "edit",
        type: "notes.write",
        payload: { id: "n1", text: "one edited here" },
        optimistic: [
          { collection: "notes", op: "patch", id: "n1", patch: { text: "one edited here" } },
        ],
      })
      .catch(() => undefined);
    void session
      .mutate({
        mutationId: "delete",
        type: "notes.delete",
        payload: { id: "n3" },
        optimistic: [{ collection: "notes", op: "delete", id: "n3" }],
      })
      .catch(() => undefined);
  };
  const offline = f.open();
  await offline.session.localReady;
  change(offline.session);
  await expect.poll(() => offline.session.getPendingCount()).toBe(2);
  const shows = async ({ session, notes }: typeof offline) => {
    const one = session.getPartition("one");
    one.open();
    await expect.poll(one.isLoaded).toBe(true);
    expect(notes("one")).toEqual(["one edited here"]);
  };
  await shows(offline);
  offline.session.close();

  const restarted = f.open();
  await restarted.session.localReady;
  await shows(restarted);
  f.harness.setOnline(true);
  await expect.poll(() => restarted.session.getPendingCount()).toBe(0);
  expect(restarted.notes("one")).toEqual(["one edited here"]);
});

it("has the partition of the first page in its first frame", async () => {
  const f = await openWorkspace();
  const first = f.open();
  await expect.poll(() => first.session.getStatus()).toBe("synced");
  await first.session.waitForOutboxIdle();
  first.session.close();

  f.harness.setOnline(false);
  const linked = f.open({ startAt: ({ items }) => (items?.length === 1 ? "one" : undefined) });
  // The page is drawn as soon as there are items.
  const firstFrame = new Promise<string[]>((resolve) => {
    linked.session.getCollection(itemsDescriptor).subscribe(() => resolve(linked.notes("one")));
  });
  expect(await firstFrame).toEqual(["one"]);
  await linked.session.localReady;
  expect(linked.session.getPartition("one").isLoaded()).toBe(true);
  expect(linked.notes("one")).toEqual(["one"]);
});

it("waits for the first partition when its page already opened it during hydration", async () => {
  const f = await openWorkspace();
  const first = f.open();
  await expect.poll(() => first.session.getStatus()).toBe("synced");
  await first.session.waitForOutboxIdle();
  first.session.close();
  f.harness.setOnline(false);
  const store = createIndexedDbWorkspaceStorage({
    workspaceId: "ws",
    serviceOrigin: "https://api.test",
    indexedDB: f.indexedDB,
  });
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const linked = f.open({
    storage: {
      ...store,
      partitions: {
        ...store.partitions,
        async readPartition(partition, collections) {
          started.resolve();
          await release.promise;
          return store.partitions.readPartition(partition, collections);
        },
      },
    },
    startAt: () => {
      linked.session.getPartition("one").open();
      return "one";
    },
  });
  onTestFinished(() => {
    release.resolve();
    store.close();
  });
  const firstFrame = new Promise<string[]>((resolve) => {
    linked.session.getCollection(itemsDescriptor).subscribe(() => resolve(linked.notes("one")));
  });
  await started.promise;
  await Promise.resolve();
  release.resolve();
  expect(await firstFrame).toEqual(["one"]);
  await linked.session.localReady;
  expect(linked.session.getPartition("one").isLoaded()).toBe(true);
});

it("finds the partition of a row that it does not hold", async () => {
  const f = await openWorkspace();
  const first = f.open();
  await expect.poll(() => first.session.getStatus()).toBe("synced");
  await f.write("notes.write", { id: "n3", text: "three" });
  await f.write("notes.delete", { id: "n2" });
  await expect.poll(() => first.session.findPartition(notesDescriptor, "n3")).toBe("three");
  first.session.close();

  f.harness.setOnline(false);
  const cached = f.open();
  const find = (id: string) => cached.session.findPartition(notesDescriptor, id);
  expect(await Promise.all(["n1", "n2", "n3", "n4"].map(find))).toEqual([
    "one",
    undefined,
    "three",
    undefined,
  ]);
  expect(cached.notes("one")).toEqual([]);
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
  write.objectStore("meta").put({
    key: "deferred:0",
    collection: "notes",
    items: [{ id: "n1", text: 1 }],
    partitions: ["notes\0one"],
  });
  await new Promise((resolve) => write.addEventListener("complete", resolve));
  db.close();

  const problems: unknown[] = [];
  const second = f.open({
    onProtocolError: ({ source, collection, entityId }) =>
      problems.push({ source, collection, entityId }),
  });
  await second.session.localReady;
  expect(second.items()).toBe(1);
  const one = second.session.getPartition("one");
  one.open();
  await expect.poll(one.isLoaded).toBe(true);
  expect(second.notes("one")).toEqual(["one"]);
  expect(problems).toEqual([{ source: "replica", collection: "notes", entityId: "n1" }]);
  await expect.poll(() => second.session.getStatus()).toBe("synced");
});

/** A database that stops storing or reading once `fails` says so. */
function failingIndexedDb(real: IDBFactory, fails: (call: string, value: unknown) => boolean) {
  const originals = [IDBObjectStore.prototype, IDBIndex.prototype].map((prototype) => ({
    prototype,
    put: Reflect.get(prototype, "put") as unknown,
    getAll: prototype.getAll,
  }));
  for (const { prototype, ...methods } of originals)
    for (const [name, method] of Object.entries(methods)) {
      if (typeof method !== "function") continue;
      Reflect.set(prototype, name, function call(this: object, ...args: unknown[]) {
        if (fails(name, args[0])) {
          // A full disk ends the whole transaction, so a change or a snapshot is stored in no part.
          if (this instanceof IDBObjectStore && this.transaction.objectStoreNames.contains("rows"))
            this.transaction.abort();
          throw new DOMException("Full", "QuotaExceededError");
        }
        return Reflect.apply(method, this, args);
      });
    }
  onTestFinished(() => {
    for (const { prototype, ...methods } of originals)
      for (const [name, method] of Object.entries(methods))
        if (typeof method === "function") Reflect.set(prototype, name, method);
  });
  return real;
}

const isChunk = (value: unknown) => JSON.stringify(value ?? "").includes("deferred:");

it.each([
  ["has no storage", () => null],
  [
    "cannot store the snapshot",
    (real: IDBFactory) => failingIndexedDb(real, (call, value) => call === "put" && isChunk(value)),
  ],
  ["cannot store anything", (real: IDBFactory) => failingIndexedDb(real, (call) => call === "put")],
  [
    "cannot open its storage",
    (real: IDBFactory) =>
      Object.assign(real, {
        open: () => {
          throw new DOMException("Blocked", "UnknownError");
        },
      }),
  ],
  [
    "cannot read what it stored",
    (real: IDBFactory) =>
      failingIndexedDb(real, (call, key) => call === "getAll" && String(key).startsWith("notes")),
  ],
])("keeps every partition in memory on a device that %s", async (_name, storageOf) => {
  const f = await openWorkspace();
  const { channel } = connectTabs();
  const view = f.open({ indexedDB: storageOf(f.indexedDB), broadcastChannel: channel });
  const one = view.session.getPartition("one");
  one.open();
  await expect.poll(one.isLoaded, { timeout: 5_000 }).toBe(true);
  expect(view.notes("one")).toEqual(["one"]);
  await expect.poll(() => view.session.getStatus()).toBe("synced");

  await f.write("notes.write", { id: "n3", text: "two more" });
  await f.write("notes.delete", { id: "n2" });
  await f.write("notes.write", { id: "n4", text: "one more" });
  await expect.poll(() => view.notes("one")).toEqual(["one", "one more"]);
  const two = view.session.getPartition("two");
  two.open();
  await expect.poll(two.isLoaded).toBe(true);
  expect(view.notes("two")).toEqual(["two more"]);
  expect(await view.session.findPartition(notesDescriptor, "n1")).toBe("one");
});

it("goes on in memory when the storage fails later", async () => {
  const f = await openWorkspace();
  let isFull = false;
  const indexedDB = failingIndexedDb(f.indexedDB, (call) => isFull && call === "put");
  const view = f.open({ indexedDB });
  await expect.poll(() => view.session.getStatus()).toBe("synced");
  await view.session.waitForOutboxIdle();
  isFull = true;
  await f.write("notes.write", { id: "n3", text: "two more" });
  const two = view.session.getPartition("two");
  two.open();
  await expect.poll(() => view.notes("two")).toEqual(["two", "two more"]);
  await expect.poll(two.isLoaded).toBe(true);
  await expect.poll(() => view.session.getStatus()).toBe("synced");
});

it("never gives all rows of a collection with partitions", async () => {
  const f = await openWorkspace();
  const { session } = f.open();
  // @ts-expect-error -- Only `getPartition` takes it.
  expect(() => session.getCollection(notesDescriptor)).toThrow("only read by partition");
  // @ts-expect-error -- And only that.
  expect(() => session.getPartition("one").getCollection(itemsDescriptor)).toThrow("partitioned");
});

it("refuses a collection with partitions that the Service sends with the first view", async () => {
  const f = await openWorkspace();
  const problems: unknown[] = [];
  const items = definePartitionedWorkspaceCollection({
    name: "items",
    schema: z.looseObject({ id: z.string() }),
    getKey: ({ id }) => id,
    partitionOf: ({ id }) => id,
  });
  const view = f.open({
    collections: [items, notesDescriptor],
    onProtocolError: ({ source, collection }) => problems.push({ source, collection }),
  });
  await expect.poll(() => view.session.getStatus()).toBe("error");
  expect(problems).toEqual([{ source: "service", collection: "items" }]);
});

it("asks again after a restart for what it could not store, also when later changes were stored", async () => {
  const f = await openWorkspace();
  let isFull = false;
  const refused: unknown[] = [];
  const indexedDB = failingIndexedDb(f.indexedDB, (call, value) => {
    if (isFull && call === "put") refused.push(Reflect.get(Object(value), "key"));
    return isFull && call === "put";
  });
  const first = f.open({ indexedDB });
  await expect.poll(() => first.session.getStatus()).toBe("synced");
  await first.session.waitForOutboxIdle();
  const stored = first.session.getSeq();

  // A deletion and a new item are lost, and so is the snapshot that is asked for in their place.
  isFull = true;
  await f.write("notes.delete", { id: "n2" });
  await f.write("items.create", { id: "lost", title: "Lost" });
  await expect.poll(() => first.session.getSeq()).toBe(stored + 2);
  await expect.poll(() => refused).toContain("snapshot:0");
  await expect.poll(() => first.session.getStatus()).toBe("synced");
  await first.session.waitForOutboxIdle();
  isFull = false;
  await f.write("notes.write", { id: "n3", text: "two more" });
  await f.write("items.create", { id: "kept", title: "Kept" });
  await expect.poll(first.items).toBe(3);
  await first.session.waitForOutboxIdle();
  first.session.close();

  const next = f.open();
  await expect.poll(() => next.session.getStatus()).toBe("synced");
  expect(next.items()).toBe(3);
  const two = next.session.getPartition("two");
  two.open();
  await expect.poll(two.isLoaded).toBe(true);
  expect(next.notes("two")).toEqual(["two more"]);
});
