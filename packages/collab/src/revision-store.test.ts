import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { expect, it } from "vitest";

import { formatTaskDescriptionRoomId } from "./schema.ts";
import {
  COLLAB_REVISIONS_MIGRATIONS,
  CollabRevisionStore,
  type CollabBlobStoragePort,
} from "./server.ts";

function makeMemoryBlobs(): {
  readonly port: CollabBlobStoragePort;
  readonly map: Map<string, string>;
} {
  const map = new Map<string, string>();
  return {
    map,
    port: {
      put(key, value) {
        map.set(key, value);
        return Promise.resolve();
      },
      get(key) {
        return Promise.resolve(map.get(key) ?? null);
      },
      delete(key) {
        map.delete(key);
        return Promise.resolve();
      },
    },
  };
}

const roomId = formatTaskDescriptionRoomId("task-1");
function edit(text: string, now: number) {
  return {
    workspaceId: "ws-1",
    roomId,
    entityType: "task",
    entityId: "task-1",
    editorAccountIds: ["alice", "bob"],
    editorNames: { alice: "Alice", bob: "Bob" },
    now,
    cause: "edit" as const,
    title: null,
    restoredFromId: null,
    restoredFromCreatedAt: null,
    body: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { blockId: "p1" },
          content: text ? [{ type: "text", text }] : [],
        },
      ],
    },
  };
}

it("keeps 32 KB inline, offloads the next byte and removes external bodies on purge", async () => {
  const sqlite = openNodeSqliteStore(":memory:");
  const blobs = makeMemoryBlobs();
  try {
    const store = new CollabRevisionStore(sqlite, { blobStorage: blobs.port });
    const padding = 32768 - new TextEncoder().encode(JSON.stringify(edit("A", 0).body)).length;
    const inline = edit("A" + "x".repeat(padding), 1);
    await store.recordRevision({ ...inline, id: "first" });
    expect(blobs.map.size).toBe(0);
    const external = edit("AB" + "x".repeat(padding), 2);
    await store.recordRevision({ ...external, id: "second" });
    expect(blobs.map.get("workspaces/ws-1/revisions/second.json")).toBe(
      JSON.stringify(external.body),
    );
    expect((await store.getRevision("first"))?.body).toEqual(inline.body);
    expect(await store.getRevision("second")).toMatchObject({
      body: external.body,
      changes: { modified: 1 },
      editors: [
        { kind: "member", accountId: "alice", name: "Alice" },
        { kind: "member", accountId: "bob", name: "Bob" },
      ],
    });
    expect(await store.getRevision("second", "another-room")).toBeNull();
    await store.purgeEntityRevisions("task", "task-1");
    expect(store.listRevisions(roomId)).toEqual({ revisions: [], nextCursor: null });
    expect(blobs.map.size).toBe(0);
  } finally {
    sqlite.close();
  }
});

it("skips empty starts and identical edits and pages backward without duplicating the cursor", async () => {
  const sqlite = openNodeSqliteStore(":memory:");
  try {
    const store = new CollabRevisionStore(sqlite);
    await store.recordRevision({ ...edit("", 0), cause: "start" });
    await store.recordRevision(edit("", 1));
    expect(store.listRevisions(roomId).revisions).toHaveLength(0);
    await store.recordRevision({ ...edit("1", 1), cause: "start" });
    for (let i = 1; i <= 51; i++) await store.recordRevision(edit(String(i), i));
    const page = store.listRevisions(roomId);
    expect(page.revisions).toHaveLength(50);
    expect(page.revisions[0]?.revisionNumber).toBe(51);
    expect(page.nextCursor).toBe(2);
    expect(store.listRevisions(roomId, 2)).toMatchObject({
      revisions: [{ cause: "start", revisionNumber: 1 }],
      nextCursor: null,
    });
  } finally {
    sqlite.close();
  }
});

it("drops markdown history at migration and keeps old R2 objects reachable for cleanup", async () => {
  const sqlite = openNodeSqliteStore(":memory:");
  const blobs = makeMemoryBlobs();
  try {
    runNamespaceMigrations(
      sqlite,
      [
        {
          ...COLLAB_REVISIONS_MIGRATIONS,
          migrations: COLLAB_REVISIONS_MIGRATIONS.migrations.slice(0, 3),
        },
      ],
      { now: () => 1 },
    );
    for (const id of ["one", "two"]) {
      const key = "workspaces/ws-1/revisions/" + id + ".md";
      await blobs.port.put(key, "old");
      sqlite.run(
        "INSERT INTO collab_revisions (id,room_id,entity_type,entity_id,revision_number,r2_key,byte_length,editor_account_ids_json,created_at) VALUES (?,?,'task',?,1,?,3,'[]',1)",
        id,
        formatTaskDescriptionRoomId(id),
        id,
        key,
      );
    }
    const store = new CollabRevisionStore(sqlite, { blobStorage: blobs.port });
    expect(await store.getRevision("one")).toBeNull();
    await store.purgeEntityRevisions("task", "one");
    expect([...blobs.map.keys()]).toEqual(["workspaces/ws-1/revisions/two.md"]);
    expect(store.hasRevisionWork()).toBe(true);
    const unavailable = new CollabRevisionStore(sqlite);
    await expect(unavailable.sweepRevisions(2)).rejects.toThrow("requires blob storage");
    expect(store.hasRevisionWork()).toBe(true);
    await store.sweepRevisions(60_002);
    expect(store.hasRevisionWork()).toBe(false);
    expect(blobs.map.size).toBe(0);
  } finally {
    sqlite.close();
  }
});

const day = 86_400_000;

it("retains UTC day ends per room, names and restores, folding attribution into the next version", async () => {
  const sqlite = openNodeSqliteStore(":memory:");
  const blobs = makeMemoryBlobs();
  try {
    const store = new CollabRevisionStore(sqlite, { blobStorage: blobs.port, r2ThresholdBytes: 1 });
    await store.recordRevision({ ...edit("one", 1), id: "one", editorAccountIds: ["alice"] });
    await store.recordRevision({ ...edit("two", 2), id: "two", editorAccountIds: ["bob"] });
    await store.recordRevision({ ...edit("three", 3), id: "three", editorAccountIds: ["bob"] });
    sqlite.run("UPDATE collab_revisions SET name='Milestone' WHERE id='three'");
    await store.recordRevision({
      ...edit("one", 4),
      id: "four",
      cause: "restore",
      restoredFromId: "one",
      restoredFromCreatedAt: 1,
    });
    await store.recordRevision({ ...edit("five", day - 1), id: "five" });
    await store.recordRevision({ ...edit("six", day), id: "six" });
    await store.recordRevision({
      ...edit("other", day),
      id: "other",
      roomId: formatTaskDescriptionRoomId("other"),
      entityId: "other",
    });
    await store.recordRevision({ ...edit("seven", day), id: "seven" });
    await store.recordRevision({ ...edit("eight", day), id: "eight" });
    await store.sweepRevisions(30 * day + 1);
    expect(store.listRevisions(roomId).revisions).toHaveLength(8);
    await store.sweepRevisions(31 * day);
    expect(store.listRevisions(roomId).revisions.map((r) => r.id)).toEqual([
      "eight",
      "seven",
      "six",
      "five",
      "four",
      "three",
    ]);
    expect(await store.getRevision("three")).toMatchObject({
      changes: null,
      name: "Milestone",
      editors: [
        { accountId: "bob", name: "Bob" },
        { accountId: "alice", name: "Alice" },
      ],
    });
    expect(await store.getRevision("four")).toMatchObject({
      restoredFromCreatedAt: 1,
      changes: { modified: 1 },
    });
    expect(await store.getRevision("other")).toMatchObject({ id: "other" });
    await store.sweepRevisions(31 * day + 1);
    expect(store.listRevisions(roomId).revisions.map((r) => r.id)).toEqual([
      "eight",
      "five",
      "four",
      "three",
    ]);
    expect(blobs.map.size).toBe(5);
  } finally {
    sqlite.close();
  }
});

it("continues a bounded sweep after a restart and accepts new writes between batches", async () => {
  const sqlite = openNodeSqliteStore(":memory:");
  const blobs = makeMemoryBlobs();
  try {
    const options = { blobStorage: blobs.port, r2ThresholdBytes: 1 };
    const store = new CollabRevisionStore(sqlite, options);
    for (let i = 1; i <= 35; i++) await store.recordRevision(edit(String(i), i));
    expect(await store.sweepRevisions(31 * day)).toBe(true);
    expect(blobs.map.size).toBe(3);
    await store.recordRevision(edit("New", 31 * day));
    const resumed = new CollabRevisionStore(sqlite, options);
    expect(await resumed.sweepRevisions(31 * day + 1000)).toBe(false);
    expect(blobs.map.size).toBe(2);
    expect(resumed.listRevisions(roomId).revisions.map((r) => r.revisionNumber)).toEqual([36, 35]);
  } finally {
    sqlite.close();
  }
});

it("keeps a named version beyond 30 days until its name is cleared", async () => {
  const sqlite = openNodeSqliteStore(":memory:");
  try {
    const store = new CollabRevisionStore(sqlite);
    await store.recordRevision({ ...edit("first", 1), id: "first" });
    await store.recordRevision(edit("second", 2));
    expect(store.nameRevision("another-room", "first", "Wrong")).toBeNull();
    store.nameRevision(roomId, "first", "Milestone");
    await store.sweepRevisions(365 * 86400000);
    expect(await store.getRevision("first")).toMatchObject({ name: "Milestone" });
    store.nameRevision(roomId, "first", null);
    await store.sweepRevisions(366 * 86400000);
    expect(await store.getRevision("first")).toBeNull();
  } finally {
    sqlite.close();
  }
});
