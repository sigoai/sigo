import { openNodeSqliteStore, runNamespaceMigrations, type SqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it, onTestFinished } from "vitest";

import {
  getTaskContextInputSchema,
  groupTaskCommentThreads,
  type TaskComment,
} from "./contract.ts";
import { isTaskComment, taskCommentSchema } from "./contract/task-comments.ts";
import { createTasksWorkspaceModule } from "./server.ts";
import { TASKS_DO_MIGRATIONS } from "./server/migrations.ts";

const MONTH = 30 * 24 * 60 * 60 * 1000;

function openStore(): SqliteStore {
  const store = openNodeSqliteStore(":memory:");
  onTestFinished(() => store.close());
  return store;
}

async function openWorkspace(store = openStore()) {
  let now = 1_000;
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    now: () => now,
    modules: [createTasksWorkspaceModule()],
  });
  await kernel.applyRosterSnapshot({
    workspaceId: "payments",
    workspaceKey: "PAY",
    deletedAt: null,
    rosterVersion: 1,
    members: [
      { accountId: "ada", name: "Ada", role: "owner" },
      { accountId: "bea", name: "Bea", role: "member" },
      { accountId: "gus", name: "Gus", role: "guest" },
    ],
  });
  const mutate = (
    accountId: string,
    type: string,
    payload: unknown,
    mutationId: string = crypto.randomUUID(),
  ) => kernel.executeMutation({ type, payload, accountId, mutationId });
  const snapshot = async () => {
    const pulled = await kernel.pull({ accountId: "ada", sinceSeq: 0 });
    if (pulled.mode !== "snapshot") throw new Error("Expected a snapshot.");
    return pulled.collections;
  };
  return {
    kernel,
    mutate,
    snapshot,
    post: (accountId: string, payload: unknown, mutationId?: string) =>
      mutate(accountId, "tasks.postComment", payload, mutationId),
    rows: async (collection: string) =>
      (await snapshot()).find((entry) => entry.collection === collection)?.items,
    discussion: async (taskId: string) => {
      const context = await kernel.query({
        accountId: "gus",
        type: "tasks.getContext",
        payload: getTaskContextInputSchema.parse({ taskId }),
      });
      return (context as { commentThreads: unknown }).commentThreads;
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

it("starts a thread on a Task and replies to it, and sends both to every replica", async () => {
  const f = await openWorkspace();
  await f.mutate("ada", "tasks.create", { id: "task", title: "Pay suppliers" });
  const before = (await f.post("ada", { id: "why", taskId: "task", body: "  Why now?  " })).seq;
  f.advance(5);
  const reply = await f.post("bea", { id: "because", threadId: "why", body: "They asked." });

  const opening = {
    id: "why",
    taskId: "task",
    threadId: "why",
    body: "Why now?",
    authorId: "ada",
    authorName: "Ada",
    via: null,
    createdAt: 1_000,
    editedAt: null,
    deletedAt: null,
  };
  const answer = {
    ...opening,
    id: "because",
    body: "They asked.",
    authorId: "bea",
    authorName: "Bea",
    createdAt: 1_005,
  };
  expect(reply.result).toEqual({ comment: answer });
  expect(await f.kernel.pull({ accountId: "gus", sinceSeq: before })).toMatchObject({
    mode: "delta",
    changes: [
      { collection: "task_comments", op: "upsert", entityId: "because", payload: answer },
      { collection: "task_followers", op: "upsert", entityId: "task:bea" },
      // That it is news for the author of the Task is not for others.
      { collection: "withheld", op: "delete", entityId: "withheld" },
    ],
  });
  const thread = { id: "why", taskId: "task", resolution: null };
  expect(await f.rows("task_comment_threads")).toEqual([thread]);
  expect(await f.rows("task_comments")).toEqual([opening, answer]);
  expect(await f.discussion("task")).toEqual([{ ...thread, comments: [opening, answer] }]);
});

it("cannot store a reply to a reply, or a comment without exactly one place", async () => {
  const f = await openWorkspace();
  await f.mutate("ada", "tasks.create", { id: "task", title: "Pay suppliers" });
  await f.post("ada", { id: "why", taskId: "task", body: "Why?" });
  await f.post("bea", { id: "because", threadId: "why", body: "Because." });

  await expect(
    f.post("ada", { id: "nested", threadId: "because", body: "Really?" }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  for (const place of [{}, { taskId: "task", threadId: "why" }]) {
    await expect(f.post("ada", { id: "lost", body: "Where?", ...place })).rejects.toMatchObject({
      code: "INVALID_MUTATION",
    });
  }
  await expect(f.mutate("ada", "tasks.comment", {})).rejects.toMatchObject({
    code: "INVALID_MUTATION",
    message: "Unknown mutation type: tasks.comment",
  });
});

it("accepts 65,536 characters and refuses more, or none", async () => {
  const f = await openWorkspace();
  await f.mutate("ada", "tasks.create", { id: "task", title: "Pay suppliers" });
  await f.post("ada", { id: "long", taskId: "task", body: "x".repeat(65_536) });
  for (const body of ["x".repeat(65_537), " \n "]) {
    await expect(f.post("ada", { id: "bad", taskId: "task", body })).rejects.toMatchObject({
      code: "INVALID_MUTATION",
    });
  }
});

it("sends the Tasks first and names the comments as what may arrive later", async () => {
  const f = await openWorkspace();
  const collections = await f.snapshot();
  expect(
    collections.filter(({ deferred }) => deferred).map(({ collection }) => collection),
  ).toEqual(["task_comment_threads", "task_comments", "task_comment_reactions", "task_followers"]);
  expect(collections.findIndex(({ collection }) => collection === "tasks")).toBeLessThan(
    collections.findIndex(({ deferred }) => deferred),
  );
});

it("lets a Guest comment and reply, and nothing more", async () => {
  const f = await openWorkspace();
  await f.mutate("ada", "tasks.create", { id: "task", title: "Pay suppliers" });
  await f.post("gus", { id: "ask", taskId: "task", body: "When?" });
  await f.post("gus", { id: "again", threadId: "ask", body: "Anyone?" });
  expect(await f.rows("task_comments")).toMatchObject([{ authorId: "gus" }, { authorId: "gus" }]);
  await expect(
    f.mutate("gus", "tasks.update", { id: "task", title: "Mine" }),
  ).rejects.toMatchObject({ code: "GUEST_READ_ONLY" });
});

it("records the agent that wrote a comment without giving it any right", async () => {
  const f = await openWorkspace();
  await f.mutate("ada", "tasks.create", { id: "task", title: "Pay suppliers" });
  await f.post("bea", { id: "done", taskId: "task", body: "Fixed.", via: "Codex" });
  expect(await f.rows("task_comments")).toMatchObject([
    { authorId: "bea", authorName: "Bea", via: "Codex" },
  ]);
  await expect(
    f.mutate("gus", "tasks.update", { id: "task", title: "Mine", via: "Codex" }),
  ).rejects.toMatchObject({ code: "GUEST_READ_ONLY" });
});

it("says who deleted the Task when a comment or a reply comes too late", async () => {
  const f = await openWorkspace();
  await f.mutate("ada", "tasks.create", { id: "task", title: "Pay suppliers" });
  await f.post("ada", { id: "why", taskId: "task", body: "Why?" });
  await f.mutate("bea", "tasks.delete", { id: "task" });
  for (const place of [{ taskId: "task" }, { threadId: "why" }]) {
    await expect(f.post("gus", { id: "late", body: "Wait", ...place })).rejects.toMatchObject({
      code: "CONFLICT",
      message: "PAY-1 was deleted by Bea",
      data: { reason: "task_deleted", deletedByName: "Bea" },
    });
  }
});

it("answers a repeated post from its receipt, and refuses a taken id", async () => {
  const f = await openWorkspace();
  await f.mutate("ada", "tasks.create", { id: "task", title: "Pay suppliers" });
  const payload = { id: "why", taskId: "task", body: "Why?" };
  const first = await f.post("ada", payload, "queued-offline");
  expect(await f.post("ada", payload, "queued-offline")).toEqual({ ...first, deduplicated: true });
  expect(await f.rows("task_comments")).toHaveLength(1);
  await expect(f.post("bea", payload)).rejects.toMatchObject({ code: "CONFLICT" });
});

it("takes the discussion off every replica when its Task is purged", async () => {
  const f = await openWorkspace();
  await f.mutate("ada", "tasks.create", { id: "task", title: "Pay suppliers" });
  await f.post("ada", { id: "why", taskId: "task", body: "Why?" });
  await f.post("bea", { id: "because", threadId: "why", body: "Because." });
  const { seq } = await f.mutate("ada", "tasks.delete", { id: "task" });
  f.advance(MONTH);
  await f.kernel.onAlarm();
  expect(await f.rows("task_comments")).toEqual([]);
  expect(await f.rows("task_comment_threads")).toEqual([]);
  const delta = await f.kernel.pull({ accountId: "gus", sinceSeq: seq });
  expect(
    delta.mode === "delta" &&
      delta.changes.map(({ op, entityId }) => `${op} ${entityId}`).toSorted(),
  ).toEqual(["delete because", "delete task:ada", "delete task:bea", "delete why", "delete why"]);
});

it("turns each old comment into a thread of one, with its text, author and time", async () => {
  const store = openStore();
  const old = { ...TASKS_DO_MIGRATIONS, migrations: TASKS_DO_MIGRATIONS.migrations.slice(0, 30) };
  runNamespaceMigrations(store, [old]);
  store.run(`
    INSERT INTO tasks (id, number, title, created_by, created_at, updated_at)
    VALUES ('task', 1, 'Pay suppliers', 'ada', 1, 1)
  `);
  store.run(`
    INSERT INTO task_events (id, task_id, kind, actor_account_id, actor_name, created_at)
    VALUES ('e1', 'task', 'updated', 'left', 'Lee', 1), ('e2', 'task', 'updated', 'left', 'Lee Park', 2)
  `);
  store.run(`
    INSERT INTO task_comments (id, task_id, body, author_id, created_at)
    VALUES ('c1', 'task', '  First ', 'left', 7), ('c2', 'task', 'Second', 'nobody', 8)
  `);

  const migrate = () =>
    runNamespaceMigrations(store, [TASKS_DO_MIGRATIONS], { allowUnregisteredObjects: true });
  expect(migrate().applied).not.toEqual([]);
  const migrated = store.all("SELECT * FROM task_comments ORDER BY id");
  expect(migrate().applied).toEqual([]);
  expect(store.all("SELECT * FROM task_comments ORDER BY id")).toEqual(migrated);

  const f = await openWorkspace(store);
  expect(await f.rows("task_comment_threads")).toEqual([
    { id: "c1", taskId: "task", resolution: null },
    { id: "c2", taskId: "task", resolution: null },
  ]);
  const plain = { taskId: "task", via: null, editedAt: null, deletedAt: null };
  expect(await f.rows("task_comments")).toEqual([
    {
      ...plain,
      id: "c1",
      threadId: "c1",
      body: "  First ",
      authorId: "left",
      authorName: "Lee Park",
      createdAt: 7,
    },
    {
      ...plain,
      id: "c2",
      threadId: "c2",
      body: "Second",
      authorId: "nobody",
      authorName: null,
      createdAt: 8,
    },
  ]);
  await f.post("ada", { id: "reply", threadId: "c1", body: "Still true?" });
});

it("keeps the opening comment first, whatever a device's clock says", () => {
  const comment = (id: string, threadId: string, createdAt: number): TaskComment => ({
    id,
    taskId: "task",
    threadId,
    body: id,
    authorId: "ada",
    authorName: "Ada",
    via: null,
    createdAt,
    editedAt: null,
    deletedAt: null,
  });
  const threads = ["late", "early", "arriving"].map((id) => ({
    id,
    taskId: "task",
    resolution: null,
  }));
  const views = groupTaskCommentThreads(threads, [
    comment("offline-reply", "late", 5),
    comment("late", "late", 9),
    comment("early", "early", 6),
    comment("orphan", "arriving", 1),
  ]);
  expect(views.map(({ comments }) => comments.map(({ id }) => id))).toEqual([
    ["early"],
    ["late", "offline-reply"],
  ]);
});

it("reads a row without Zod as the contract does", () => {
  const row = {
    id: "why",
    taskId: "task",
    threadId: "why",
    body: "",
    authorId: "ada",
    authorName: null,
    via: null,
    createdAt: 0,
    editedAt: null,
    deletedAt: null,
  };
  const rows: unknown[] = [
    row,
    { ...row, body: null, deletedAt: 2 },
    { ...row, authorId: "x".repeat(128), authorName: "Ada", via: "Codex", editedAt: 1 },
    null,
    [],
    "why",
    {},
    { ...row, id: "" },
    { ...row, taskId: "x".repeat(65) },
    { ...row, threadId: undefined },
    { ...row, authorId: "x".repeat(129) },
    { ...row, authorId: "" },
    { ...row, authorName: undefined },
    { ...row, via: 1 },
    { ...row, body: undefined },
    { ...row, createdAt: -1 },
    { ...row, createdAt: 1.5 },
    { ...row, createdAt: "0" },
    { ...row, editedAt: undefined },
    { ...row, editedAt: 2 ** 53 },
    { ...row, body: null },
    { ...row, deletedAt: 2 },
  ];
  const read = rows.map((raw) => isTaskComment(raw));
  expect(read).toEqual(rows.map((raw) => taskCommentSchema.safeParse(raw).success));
  expect(read.filter(Boolean)).toHaveLength(3);
});
