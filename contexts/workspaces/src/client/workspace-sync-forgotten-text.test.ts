import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { expect, it, onTestFinished } from "vitest";
import { z } from "zod";

import type { WorkspaceContentModule } from "../server.ts";
import { createTestHarness, itemsDescriptor } from "./testing/workspace-sync-harness.ts";
import {
  definePartitionedWorkspaceCollection,
  defineWorkspaceCollection,
  openWorkspaceSyncSession,
  type OpenWorkspaceSyncSessionOptions,
} from "./workspace-sync-client.ts";
import { createIndexedDbWorkspaceStorage, workspaceSyncDbName } from "./workspace-sync-idb.ts";

// Text that a person deleted or edited leaves the storage of every device when the change arrives,
// not with the next snapshot (ADR-0112). These tests read the database itself.

const ORIGIN = "https://api.test";
const noteSchema = z.object({ id: z.string(), text: z.string() });
const notes = definePartitionedWorkspaceCollection({
  name: "notes",
  schema: noteSchema,
  getKey: ({ id }) => id,
  partitionOf: () => "all",
});
const pages = defineWorkspaceCollection({
  name: "pages",
  schema: noteSchema,
  getKey: ({ id }) => id,
});

/** The same rows in the first view (`pages`) and in a partition that no page has open (`notes`). */
function createTextModule(collection: "notes" | "pages"): WorkspaceContentModule {
  const table = collection === "notes" ? "nte_rows" : "pge_rows";
  const read: WorkspaceContentModule["readSnapshot"] = (tx) => [
    { collection, items: tx.all(`SELECT id, text FROM ${table}`) },
  ];
  return {
    name: collection,
    migrations: {
      namespace: collection,
      prefix: table.slice(0, 4),
      migrations: [
        {
          version: 1,
          name: "create",
          sql: `CREATE TABLE ${table} (id TEXT PRIMARY KEY, text TEXT NOT NULL);`,
        },
      ],
    },
    mutations: {
      [`${collection}.write`]: (ctx, payload) => {
        const row = noteSchema.parse(payload);
        ctx.tx.run(`INSERT OR REPLACE INTO ${table} (id, text) VALUES (?, ?)`, row.id, row.text);
        ctx.emitChange({ collection, op: "upsert", entityId: row.id, payload: row });
        return null;
      },
      [`${collection}.delete`]: (ctx, payload) => {
        const { id } = z.object({ id: z.string() }).parse(payload);
        ctx.tx.run(`DELETE FROM ${table} WHERE id = ?`, id);
        ctx.emitChange({ collection, op: "delete", entityId: id, payload: null });
        return null;
      },
    },
    ...(collection === "notes" ? { readDeferredSnapshot: read } : { readSnapshot: read }),
  };
}

async function openWorkspace() {
  const harness = createTestHarness({
    modules: [createTextModule("notes"), createTextModule("pages")],
  });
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
  for (const collection of ["notes", "pages"]) {
    await write(`${collection}.write`, { id: "gone", text: "to be deleted" });
    await write(`${collection}.write`, { id: "changed", text: "first wording" });
    await write(`${collection}.write`, { id: "kept", text: "stays as it is" });
  }
  const indexedDB = new IDBFactory();
  const open = (options: Partial<OpenWorkspaceSyncSessionOptions> = {}) => {
    const session = openWorkspaceSyncSession({
      workspaceId: "ws",
      serviceOrigin: ORIGIN,
      getToken: () => "tok-alice",
      collections: [itemsDescriptor, notes, pages],
      indexedDB,
      broadcastChannel: null,
      reconnectBaseDelayMs: 10,
      connectWebSocket: harness.connectAs("alice"),
      fetch: harness.fetchAs("alice"),
      ...options,
    });
    onTestFinished(() => session.close());
    const all = session.getPartition("all");
    const texts = () =>
      [all.getCollection(notes), session.getCollection(pages)].map((collection) =>
        collection
          .list()
          .map(({ text }) => text)
          .toSorted(),
      );
    return { session, texts, openNotes: () => all.open() };
  };
  return { harness, indexedDB, write, open };
}

/** Everything that the database of the Workspace holds. */
async function stored(indexedDB: IDBFactory): Promise<string> {
  const db = await new Promise<IDBDatabase>((resolve) => {
    const request = indexedDB.open(workspaceSyncDbName(ORIGIN, "ws"));
    request.addEventListener("success", () => resolve(request.result));
  });
  const all = await Promise.all(
    [...db.objectStoreNames].map(
      (name) =>
        new Promise<unknown>((resolve) => {
          const request = db.transaction(name, "readonly").objectStore(name).getAll();
          request.addEventListener("success", () => resolve(request.result));
        }),
    ),
  );
  db.close();
  return JSON.stringify(all);
}

const AFTER = [
  ["second wording", "stays as it is"],
  ["second wording", "stays as it is"],
];

it("removes deleted and earlier text from the database when the change arrives", async () => {
  const f = await openWorkspace();
  const { session, texts } = f.open();
  await expect.poll(() => session.getStatus()).toBe("synced");
  await expect.poll(() => stored(f.indexedDB)).toContain("to be deleted");
  expect(texts()[0]).toEqual([]);

  for (const collection of ["notes", "pages"]) {
    await f.write(`${collection}.delete`, { id: "gone" });
    await f.write(`${collection}.write`, { id: "changed", text: "second wording" });
  }
  await expect.poll(() => stored(f.indexedDB)).not.toMatch(/to be deleted|first wording/);
  session.close();

  // Nothing else went with it.
  f.harness.setOnline(false);
  const cached = f.open();
  await cached.session.localReady;
  cached.openNotes();
  await expect.poll(cached.texts).toEqual(AFTER);
});

it("removes it at the next start when the app stopped before", async () => {
  const f = await openWorkspace();
  const first = f.open();
  await expect.poll(() => first.session.getStatus()).toBe("synced");
  await first.session.waitForOutboxIdle();
  first.session.close();

  // The changes were stored, and the app was gone before it did anything else.
  const storage = createIndexedDbWorkspaceStorage({
    workspaceId: "ws",
    serviceOrigin: ORIGIN,
    indexedDB: f.indexedDB,
  });
  let seq = 100;
  for (const collection of ["notes", "pages"]) {
    const change = { collection, actorAccountId: "alice", createdAt: 1 };
    await storage.saveDelta({
      seq: (seq += 1),
      partition: null,
      change: { ...change, seq, op: "delete", entityId: "gone", payload: null },
    });
    await storage.saveDelta({
      seq: (seq += 1),
      partition: collection === "notes" ? "all" : null,
      change: {
        ...change,
        seq,
        op: "upsert",
        entityId: "changed",
        payload: { id: "changed", text: "second wording" },
      },
    });
  }
  storage.close();
  expect(await stored(f.indexedDB)).toMatch(/to be deleted.*first wording/s);

  f.harness.setOnline(false);
  const next = f.open();
  next.openNotes();
  await expect.poll(next.texts).toEqual(AFTER);
  await expect.poll(() => stored(f.indexedDB)).not.toMatch(/to be deleted|first wording/);
});

it("keeps the replica and the queued changes of a database that version 1 wrote", async () => {
  const f = await openWorkspace();
  const kept = { id: "kept", text: "stays as it is" };
  const old = { id: "changed", text: "first wording" };
  const changed = { id: "changed", text: "second wording" };
  await new Promise<void>((resolve) => {
    const request = f.indexedDB.open(workspaceSyncDbName(ORIGIN, "ws"), 1);
    request.addEventListener("upgradeneeded", () => {
      const meta = request.result.createObjectStore("meta", { keyPath: "key" });
      const rows = request.result.createObjectStore("rows", { keyPath: "pk" });
      rows.createIndex("byCollection", "collection");
      request.result.createObjectStore("outbox", { keyPath: "key" });
      meta.put({ key: "state", workspaceId: "ws", workspaceKey: "WS", seq: 4, updatedAt: 1 });
      meta.put({ key: "snapshot", collections: { items: [], pages: [kept, old] } });
      const change = { collection: "pages", id: "changed", op: "upsert", item: changed };
      rows.put({ pk: "pages\0changed", ...change });
    });
    request.addEventListener("success", () => {
      request.result.close();
      resolve();
    });
  });
  f.harness.setOnline(false);
  const { session, texts } = f.open();
  await session.localReady;
  expect(texts()[1]).toEqual(["second wording", "stays as it is"]);
  expect(session.getSeq()).toBe(4);
  expect(await stored(f.indexedDB)).not.toContain("first wording");
});
