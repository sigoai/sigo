import { openNodeSqliteStore, type SqliteStore } from "@sigo/sqlite-store";
import { afterEach, beforeEach, expect, it } from "vitest";
import { z } from "zod";

import { WorkspaceStoreKernel, type WorkspaceContentModule } from "./workspace-store-kernel.ts";

const NOTES_MODULE: WorkspaceContentModule = {
  name: "notes",
  syncContract: {
    collections: { notes: z.object({ id: z.string(), title: z.string() }) },
    mutations: {},
  },
  migrations: {
    namespace: "notes",
    prefix: "note_",
    migrations: [
      { version: 1, name: "create_note_items", sql: "CREATE TABLE note_items (row TEXT NOT NULL)" },
    ],
  },
  readSnapshot: (tx) => [
    {
      collection: "notes",
      items: tx
        .all("SELECT row FROM note_items")
        .map((raw): unknown => JSON.parse(z.object({ row: z.string() }).parse(raw).row)),
    },
  ],
  mutations: {
    "notes.write": (ctx, payload) => {
      ctx.tx.run("INSERT INTO note_items (row) VALUES (?)", JSON.stringify(payload));
      ctx.emitChange({ collection: "notes", op: "upsert", entityId: "n1", payload });
      return null;
    },
    "notes.remove": (ctx) => {
      ctx.emitChange({ collection: "notes", op: "delete", entityId: "n1", payload: null });
      return null;
    },
    "drafts.write": (ctx, payload) => {
      ctx.emitChange({ collection: "drafts", op: "upsert", entityId: "d1", payload });
      return null;
    },
  },
};

let store: SqliteStore;

beforeEach(() => {
  store = openNodeSqliteStore(":memory:");
});

afterEach(() => {
  store.close();
});

async function openKernel(verifyOutgoing: boolean) {
  const kernel = new WorkspaceStoreKernel({ store, modules: [NOTES_MODULE], verifyOutgoing });
  await kernel.applyRosterSnapshot(
    {
      workspaceId: "ws-1",
      workspaceKey: "TEAM",
      rosterVersion: 1,
      deletedAt: null,
      members: [{ accountId: "owner-1", role: "owner", name: "Ada" }],
    },
    { init: true },
  );
  const write = (type: string, payload: unknown, mutationId = "m1") =>
    kernel.executeMutation({ accountId: "owner-1", mutationId, type, payload });
  const pull = (sinceSeq: number) => kernel.pull({ accountId: "owner-1", sinceSeq });
  return { write, pull };
}

const VALID_ROW = { id: "n1", title: "Plan" };
const BROKEN_ROW = { id: "n1" };
const BROKEN_NOTE = 'Outgoing "notes" row breaks the Workspace sync contract.';

it("rejects a change that breaks the contract and rolls the write back", async () => {
  const { write, pull } = await openKernel(true);
  await expect(write("notes.write", BROKEN_ROW)).rejects.toThrow(BROKEN_NOTE);
  expect(store.all("SELECT * FROM note_items")).toEqual([]);

  // The same mutation ID is free, so nothing was recorded.
  expect(await write("notes.write", VALID_ROW)).toMatchObject({ deduplicated: false });
  expect(await write("notes.remove", null, "m2")).toMatchObject({ deduplicated: false });
  expect(await pull(0)).toMatchObject({
    mode: "snapshot",
    collections: [{ collection: "notes", items: [VALID_ROW] }],
  });
});

it("rejects a collection that no module declares", async () => {
  const { write } = await openKernel(true);
  await expect(write("drafts.write", VALID_ROW)).rejects.toThrow(
    'Collection "drafts" is missing from the Workspace sync contract.',
  );
});

it("rejects stored rows that break the contract in snapshots, deltas and repeated receipts", async () => {
  const production = await openKernel(false);
  await production.write("notes.write", VALID_ROW);
  await production.write("notes.write", BROKEN_ROW, "m2");

  const { write, pull } = await openKernel(true);
  await expect(pull(0)).rejects.toThrow(BROKEN_NOTE);
  await expect(pull(1)).rejects.toThrow(BROKEN_NOTE);
  await expect(write("notes.write", BROKEN_ROW, "m2")).rejects.toThrow(BROKEN_NOTE);
});

it("does not validate outgoing rows unless asked to", async () => {
  const { write, pull } = await openKernel(false);
  await write("notes.write", BROKEN_ROW);
  await write("drafts.write", BROKEN_ROW, "m2");
  expect(await pull(0)).toMatchObject({
    collections: [{ collection: "notes", items: [BROKEN_ROW] }],
  });
});
