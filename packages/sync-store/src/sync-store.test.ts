import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { expect, test } from "vitest";

import { SyncStore } from "./index.ts";

test("writes once, replays missed changes, and supplies a snapshot after the cursor expires", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    let now = 100;
    const broadcasts: number[][] = [];
    const sync = new SyncStore({
      store,
      now: () => now,
      changeLogRetentionMs: 10,
      mutationRetentionMs: 50,
      migrations: [
        {
          namespace: "notes",
          prefix: "notes_",
          migrations: [
            {
              version: 1,
              name: "create_notes",
              sql: "CREATE TABLE notes_items (id TEXT PRIMARY KEY, text TEXT NOT NULL)",
            },
          ],
        },
      ],
      onBroadcastChanges: (changes) => broadcasts.push(changes.map(({ seq }) => seq)),
    });
    const mutate = (mutationId: string, text: string, actorAccountId = "person-1") =>
      sync.mutate({
        actorAccountId,
        mutationId,
        type: "note.add",
        authorize: () => {
          if (actorAccountId !== "person-1") throw new Error("Access denied");
        },
        apply: ({ tx, emitChange }) => {
          tx.run("INSERT INTO notes_items (id, text) VALUES (?, ?)", mutationId, text);
          emitChange({ collection: "notes", op: "upsert", entityId: mutationId, payload: text });
          return text;
        },
      });
    const pull = (sinceSeq: number) =>
      sync.pull({
        sinceSeq,
        authorize: () => ({ notebook: "personal" }),
        readSnapshot: (tx) => [
          { collection: "notes", items: tx.all("SELECT * FROM notes_items ORDER BY id") },
        ],
      });

    expect(await mutate("1", "first")).toMatchObject({
      seq: 1,
      result: "first",
      deduplicated: false,
    });
    expect(await mutate("1", "duplicate")).toMatchObject({
      seq: 1,
      result: "first",
      deduplicated: true,
    });
    await expect(mutate("1", "unreadable", "person-2")).rejects.toThrow("Access denied");
    await mutate("2", "second");
    expect(await pull(1)).toMatchObject({
      mode: "delta",
      seq: 2,
      notebook: "personal",
      changes: [{ seq: 2, payload: "second" }],
    });
    expect(broadcasts).toEqual([[1], [2]]);

    now = 110;
    expect(await pull(1)).toMatchObject({
      mode: "snapshot",
      seq: 2,
      notebook: "personal",
      collections: [
        {
          collection: "notes",
          items: [
            { id: "1", text: "first" },
            { id: "2", text: "second" },
          ],
        },
      ],
    });
  } finally {
    store.close();
  }
});

test("tells others of a change for one account that something happened, and not what", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    const sync = new SyncStore({ store, changeLogRetentionMs: 1_000, mutationRetentionMs: 1_000 });
    const mutate = (actorAccountId: string) =>
      sync.mutate({
        actorAccountId,
        mutationId: "1",
        type: "note.add",
        authorize: () => ({}),
        apply: ({ emitChange }) => {
          const change = { op: "upsert", audienceAccountId: "ada" } as const;
          emitChange({ ...change, collection: "notes", entityId: "shared-before", payload: "a" });
          emitChange({
            ...change,
            collection: "drafts",
            entityId: "never-shared",
            payload: "b",
            neverShared: true,
          });
          return null;
        },
      });
    const pull = (accountId: string) =>
      sync.pull({ sinceSeq: 1, accountId, authorize: () => ({}), readSnapshot: () => [] });

    const withheld = [
      { seq: 1, collection: "notes", op: "delete", entityId: "shared-before", payload: null },
      { seq: 2, collection: "withheld", op: "delete", entityId: "withheld", payload: null },
    ];
    expect((await mutate("bea")).changes).toMatchObject(withheld);
    // A replayed receipt, and the change log.
    expect((await mutate("bea")).changes).toMatchObject(withheld);
    expect(await pull("bea")).toMatchObject({ mode: "delta", changes: [withheld[1]] });
    expect(await pull("ada")).toMatchObject({
      changes: [{ collection: "drafts", op: "upsert", entityId: "never-shared", payload: "b" }],
    });
  } finally {
    store.close();
  }
});
