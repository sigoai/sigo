import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it, onTestFinished } from "vitest";

import { getTaskContextInputSchema } from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";

// Editing, deleting and restoring a comment of a Task (ADR-0112, decision 0215).

const DAY = 24 * 60 * 60 * 1000;

/** Ada owns the Workspace, Bea is a member, Gus is a guest. Ada asks "why", Bea answers "because". */
const isShared = ({ collection }: { readonly collection: string }) => collection !== "withheld";

async function openDiscussion() {
  const store = openNodeSqliteStore(":memory:");
  onTestFinished(() => store.close());
  let now = 1_000;
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    now: () => now,
    modules: [createTasksWorkspaceModule()],
  });
  let rosterVersion = 0;
  const setRoster = (roles: Readonly<Record<string, "owner" | "member" | "guest">>) =>
    kernel.applyRosterSnapshot({
      workspaceId: "payments",
      workspaceKey: "PAY",
      deletedAt: null,
      rosterVersion: ++rosterVersion,
      members: Object.entries(roles).map(([accountId, role]) => ({
        accountId,
        name: accountId.toUpperCase(),
        role,
      })),
    });
  await setRoster({ ada: "owner", bea: "member", gus: "guest" });
  const send = (accountId: string, type: string, payload: object, mutationId?: string) =>
    kernel.executeMutation({
      type,
      payload,
      accountId,
      mutationId: mutationId ?? crypto.randomUUID(),
    });
  const pull = (sinceSeq: number) => kernel.pull({ accountId: "gus", sinceSeq });
  const rows = async (collection: string) => {
    const pulled = await pull(0);
    if (pulled.mode !== "snapshot") throw new Error("Expected a snapshot.");
    return pulled.collections.find((entry) => entry.collection === collection)?.items;
  };
  await send("ada", "tasks.create", { id: "task", title: "Pay suppliers" });
  await send(
    "ada",
    "comments.post",
    { id: "why", subject: { kind: "task" as const, id: "task" }, body: "Why now?" },
    "post-why",
  );
  now += 1;
  await send("bea", "comments.post", { id: "because", threadId: "why", body: "They asked." });
  return {
    store,
    kernel,
    send,
    pull,
    setRoster,
    threads: () => rows("comment_threads"),
    comments: () => rows("comments"),
    /** What a replica that has everything up to `seq` is told next. */
    news: async (seq: number) => {
      const pulled = await pull(seq);
      if (pulled.mode !== "delta") throw new Error("Expected a delta.");
      // What is new for others is in `task-updates.test.ts`.
      return pulled.changes
        .filter(isShared)
        .map(({ op, entityId, payload }) => ({ op, entityId, payload }));
    },
    seq: async () => (await pull(0)).seq,
    now: () => now,
    advance: async (ms: number) => {
      now += ms;
      await kernel.onAlarm();
    },
  };
}

it("lets only the author edit a comment, and says when it was", async () => {
  const f = await openDiscussion();
  await f.advance(500);
  const edited = await f.send("bea", "comments.edit", { id: "because", body: "  Two asked. " });
  const row = {
    id: "because",
    subject: { kind: "task" as const, id: "task" },
    threadId: "why",
    body: "Two asked.",
    authorId: "bea",
    authorName: "BEA",
    via: null,
    createdAt: 1_001,
    editedAt: 1_501,
    deletedAt: null,
  };
  expect(edited.result).toEqual({ comment: row });
  expect((await f.comments())?.[1]).toEqual(row);

  for (const [accountId, id] of [
    ["ada", "because"],
    ["gus", "because"],
    ["bea", "why"],
  ] as const) {
    await expect(f.send(accountId, "comments.edit", { id, body: "Mine" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  }
  await expect(f.send("bea", "comments.edit", { id: "because", body: " " })).rejects.toMatchObject({
    code: "INVALID_MUTATION",
  });
});

it("does not call a comment edited when its text stayed the same", async () => {
  const f = await openDiscussion();
  const before = await f.seq();
  await f.send("bea", "comments.edit", { id: "because", body: "They asked." });
  expect(await f.news(before)).toEqual([]);
});

it("lets authors delete their own comments, also as a guest, and the Owner anyone's", async () => {
  const f = await openDiscussion();
  await f.send("gus", "comments.post", {
    id: "ask",
    subject: { kind: "task" as const, id: "task" },
    body: "When?",
  });
  await f.send("gus", "comments.post", { id: "again", threadId: "ask", body: "Anyone?" });
  for (const [accountId, id] of [
    ["gus", "because"],
    ["bea", "why"],
    ["bea", "ask"],
  ] as const) {
    await expect(f.send(accountId, "comments.delete", { id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  }
  await f.send("gus", "comments.delete", { id: "again" });
  await f.send("ada", "comments.delete", { id: "ask" });
  await f.send("ada", "comments.delete", { id: "because" });
  expect(await f.comments()).toMatchObject([{ id: "why", body: "Why now?" }]);
  await expect(f.send("ada", "comments.delete", { id: "unknown" })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
});

it("keeps the place of a first comment while someone answered it", async () => {
  const f = await openDiscussion();
  const before = await f.seq();
  await f.advance(500);
  await f.send("ada", "comments.delete", { id: "why" });
  const place = { id: "why", body: null, createdAt: 1_000, deletedAt: 1_501 };
  expect(await f.news(before)).toMatchObject([{ op: "upsert", entityId: "why", payload: place }]);
  expect(await f.comments()).toMatchObject([place, { id: "because", body: "They asked." }]);

  const next = await f.seq();
  await f.send("bea", "comments.delete", { id: "because" });
  expect((await f.news(next)).map(({ op, entityId }) => `${op} ${entityId}`)).toEqual([
    "delete because",
    "delete why",
    "delete why",
  ]);
  expect([await f.threads(), await f.comments()]).toEqual([[], []]);
  const context = await f.kernel.query({
    accountId: "gus",
    type: "tasks.getContext",
    payload: getTaskContextInputSchema.parse({ taskId: "task" }),
  });
  expect(context).toMatchObject({ commentThreads: [] });
});

it("leaves nothing in the place of a deleted reply", async () => {
  const f = await openDiscussion();
  await f.send("bea", "comments.delete", { id: "because" });
  expect(await f.comments()).toMatchObject([{ id: "why" }]);
  expect(await f.threads()).toHaveLength(1);
});

it("lets the person who deleted a comment bring it back for 30 days", async () => {
  const f = await openDiscussion();
  const all = await f.comments();
  await f.send("ada", "comments.delete", { id: "because" });
  await f.send("ada", "comments.delete", { id: "why" });
  const before = await f.seq();
  await expect(f.send("bea", "comments.restore", { id: "because" })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  await f.advance(30 * DAY - 1);
  await f.send("ada", "comments.restore", { id: "because" });
  expect(await f.news(before)).toMatchObject([
    { op: "upsert", entityId: "why", payload: { subject: { kind: "task" as const, id: "task" } } },
    { op: "upsert", entityId: "why", payload: { body: null } },
    { op: "upsert", entityId: "because", payload: { body: "They asked." } },
  ]);
  await f.send("ada", "comments.restore", { id: "why" });
  expect(await f.comments()).toEqual(all);
});

it("forgets the text of a deleted comment after 30 days", async () => {
  const f = await openDiscussion();
  const text = () => f.store.all("SELECT id FROM comments WHERE body IS NOT NULL ORDER BY id");
  await f.send("bea", "comments.delete", { id: "because" });
  await f.advance(DAY);
  await f.send("ada", "comments.delete", { id: "why" });
  await f.advance(29 * DAY);
  expect(text()).toEqual([{ id: "why" }]);
  await expect(f.send("bea", "comments.restore", { id: "because" })).rejects.toMatchObject({
    code: "NOT_FOUND",
    message: "This comment can no longer be restored.",
  });
  // The next one has its own alarm.
  const due = f.store.get("SELECT scheduled_at FROM ws_alarms WHERE owner = 'comments:forget'");
  expect(due).toEqual({ scheduled_at: 1_001 + 31 * DAY });
  await f.advance(DAY);
  expect(text()).toEqual([]);
  expect(f.store.get("SELECT 1 FROM ws_alarms WHERE owner = 'comments:forget'")).toBe(undefined);
});

it("delivers a reply that was written to a thread deleted meanwhile, at any time", async () => {
  const f = await openDiscussion();
  await f.send("bea", "comments.delete", { id: "because" });
  await f.send("ada", "comments.delete", { id: "why" });
  await f.advance(40 * DAY);
  const before = await f.seq();
  await f.send("gus", "comments.post", { id: "late", threadId: "why", body: "On the train" });
  expect(await f.news(before)).toMatchObject([
    {
      op: "upsert",
      entityId: "why",
      payload: { subject: { kind: "task" as const, id: "task" }, resolution: null },
    },
    { op: "upsert", entityId: "why", payload: { body: null } },
    { op: "upsert", entityId: "late", payload: { body: "On the train" } },
    { op: "upsert", entityId: "task:task:gus" },
  ]);
  expect(await f.comments()).toMatchObject([
    { id: "why", body: null },
    { id: "late", body: "On the train" },
  ]);
});

it("says what is wrong when a change comes too late", async () => {
  const f = await openDiscussion();
  await f.send("ada", "comments.delete", { id: "because" });
  await expect(f.send("bea", "comments.edit", { id: "because", body: "No" })).rejects.toMatchObject(
    {
      code: "CONFLICT",
      message: "This comment was deleted.",
      data: { reason: "comment_deleted", subject: { kind: "task" as const, id: "task" } },
    },
  );
  // Deleting it once more changes nothing, not even who may restore it.
  await f.send("bea", "comments.delete", { id: "because" });
  await expect(f.send("bea", "comments.restore", { id: "because" })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });

  await f.send("bea", "tasks.delete", { id: "task" });
  for (const [type, payload] of [
    ["comments.edit", { id: "why", body: "Wait" }],
    ["comments.restore", { id: "because" }],
  ] as const) {
    await expect(f.send("ada", type, payload)).rejects.toMatchObject({
      code: "CONFLICT",
      data: { reason: "task_deleted" },
    });
  }
  // What someone wants gone goes, also from a Task that may come back.
  await f.send("ada", "comments.delete", { id: "why" });
  await f.send("bea", "tasks.restore", { id: "task" });
  expect(await f.comments()).toEqual([]);
});

/** Every text that the store still holds, except the deleted comment that may be restored. */
function everythingKept(f: Awaited<ReturnType<typeof openDiscussion>>): string {
  const tables = f.store.all("SELECT name FROM sqlite_master WHERE type = 'table'");
  return JSON.stringify(
    tables.map(({ name }) =>
      name === "comments"
        ? f.store.all("SELECT * FROM comments WHERE deleted_at IS NULL")
        : f.store.all(`SELECT * FROM "${String(name)}"`),
    ),
  );
}

it("takes every version of a deleted text out of the history and the receipts", async () => {
  const f = await openDiscussion();
  // An id is any text, so it may need escaping in JSON.
  const id = 'pay"\\5';
  const versions = ["SECRET first", "SECRET second", "SECRET third"];
  const start = await f.seq();
  await f.send("bea", "comments.post", { id, threadId: "why", body: versions[0] }, "m-post");
  await f.send("bea", "comments.edit", { id, body: versions[1] }, "m-edit-1");
  await f.send("bea", "comments.edit", { id, body: versions[2] }, "m-edit-2");
  await f.send("bea", "comments.post", { id: "other", threadId: "why", body: "KEPT" }, "m-other");
  await f.send("bea", "comments.delete", { id }, "m-delete-1");
  await f.send("bea", "comments.restore", { id }, "m-restore");
  expect(everythingKept(f)).toContain("SECRET third");
  expect(everythingKept(f)).not.toContain("SECRET first");
  const { seq } = await f.send("bea", "comments.delete", { id }, "m-delete-2");

  expect(everythingKept(f)).not.toContain("SECRET");
  expect(everythingKept(f)).toContain("KEPT");
  // Every place to catch up from, and the snapshot.
  for (let since = 0; since <= seq; since += 1) {
    const pulled = await f.pull(since);
    expect(JSON.stringify(pulled)).not.toContain("SECRET");
  }
  const caughtUp = await f.pull(start);
  expect(caughtUp.mode === "delta" && caughtUp.changes.map((change) => change.seq)).toEqual(
    Array.from({ length: seq - start }, (_, index) => start + 1 + index),
  );
  // A device that never heard back asks again, and still gets an answer it understands.
  for (const [mutationId, type, body] of [
    ["m-post", "comments.post", versions[0]],
    ["m-edit-1", "comments.edit", versions[1]],
    ["m-edit-2", "comments.edit", versions[2]],
    ["m-restore", "comments.restore", undefined],
  ] as const) {
    const again = await f.send("bea", type, { id, ...(body && { body }) }, mutationId);
    expect(again).toMatchObject({
      deduplicated: true,
      result: { comment: { id, body: null, deletedAt: 1_001 } },
    });
    expect(again.changes.filter(isShared)).toMatchObject([
      { op: "delete", entityId: id, payload: null },
    ]);
  }
  const kept = await f.send("bea", "comments.post", {}, "m-other");
  expect(kept).toMatchObject({ result: { comment: { body: "KEPT" } } });
});

it("takes the text of a first comment out of the history while its place stays", async () => {
  const f = await openDiscussion();
  await f.send("ada", "comments.edit", { id: "why", body: "Why this week?" });
  await f.send("ada", "comments.delete", { id: "why" });
  expect(everythingKept(f)).not.toMatch(/Why now|Why this week/);
  const again = await f.send("ada", "comments.post", {}, "post-why");
  expect(again).toMatchObject({ deduplicated: true, result: { comment: { body: null } } });
  expect(await f.comments()).toMatchObject([{ id: "why", body: null }, { id: "because" }]);
});

it("redacts a receipt from before the history was cleared for this contract", async () => {
  const f = await openDiscussion();
  f.store.run("UPDATE ws_mutations SET changes_json = '[]' WHERE mutation_id = 'post-why'");
  f.store.run("DELETE FROM ws_changes");
  await f.send("ada", "comments.delete", { id: "why" });
  expect(everythingKept(f)).not.toContain("Why now");
});

it("keeps nothing of a discussion once its Task is purged", async () => {
  const f = await openDiscussion();
  await f.send("ada", "comments.delete", { id: "why" });
  await f.send("ada", "tasks.delete", { id: "task" });
  await f.advance(30 * DAY);
  expect(f.store.all("SELECT * FROM comments")).toEqual([]);
  expect(f.store.all("SELECT * FROM comment_threads")).toEqual([]);
  expect(everythingKept(f)).not.toMatch(/Why now|They asked/);
});

const settle = (conclusionId: string | null) => ({ threadId: "why", resolution: { conclusionId } });
const byAda = { resolvedBy: "ada", resolvedByName: "ADA", resolvedAt: 1_001 };

it("keeps a thread resolved without a conclusion when the conclusion is deleted", async () => {
  const f = await openDiscussion();
  await f.send("ada", "comments.setThreadResolution", settle("because"));
  const before = await f.seq();
  await f.send("bea", "comments.delete", { id: "because" });
  const resolution = { ...byAda, conclusionId: null };
  expect(await f.news(before)).toMatchObject([
    { op: "upsert", entityId: "why", payload: { resolution } },
    { op: "delete", entityId: "because" },
  ]);
  expect(await f.threads()).toMatchObject([{ id: "why", resolution }]);
  await f.send("bea", "comments.restore", { id: "because" });
  expect(await f.threads()).toMatchObject([{ resolution }]);
});

it("does not settle or open a thread in which nobody says anything any more", async () => {
  const f = await openDiscussion();
  await f.send("ada", "comments.delete", { id: "because" });
  await f.send("ada", "comments.delete", { id: "why" });
  const before = await f.seq();
  for (const input of [settle(null), { threadId: "why", resolution: null }]) {
    await expect(f.send("ada", "comments.setThreadResolution", input)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  }
  expect(await f.news(before)).toEqual([]);
});

it("brings a resolved thread back open with a late reply", async () => {
  const f = await openDiscussion();
  await f.send("ada", "comments.setThreadResolution", settle("because"));
  await f.send("ada", "comments.delete", { id: "because" });
  await f.send("ada", "comments.delete", { id: "why" });
  const before = await f.seq();
  await f.send("gus", "comments.post", { id: "late", threadId: "why", body: "On the train" });
  expect(await f.news(before)).toMatchObject([
    {
      op: "upsert",
      entityId: "why",
      payload: { subject: { kind: "task" as const, id: "task" }, resolution: null },
    },
    { op: "upsert", entityId: "why", payload: { body: null } },
    { op: "upsert", entityId: "late", payload: { body: "On the train" } },
    { op: "upsert", entityId: "task:task:gus" },
  ]);
  expect(await f.threads()).toMatchObject([{ id: "why", resolution: null }]);
});

it("brings a resolved thread back as it was with a restored comment", async () => {
  const f = await openDiscussion();
  await f.send("ada", "comments.setThreadResolution", settle(null));
  await f.send("ada", "comments.delete", { id: "because" });
  await f.send("ada", "comments.delete", { id: "why" });
  expect(await f.threads()).toEqual([]);
  await f.send("ada", "comments.restore", { id: "why" });
  expect(await f.threads()).toMatchObject([{ resolution: { ...byAda, conclusionId: null } }]);
});
