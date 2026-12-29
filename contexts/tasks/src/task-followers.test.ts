import { openNodeSqliteStore, runNamespaceMigrations, type SqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it, onTestFinished } from "vitest";

import { createTasksWorkspaceModule } from "./server.ts";
import { TASKS_DO_MIGRATIONS } from "./server/migrations.ts";

const PEOPLE = [
  { accountId: "ada", name: "Ada", role: "owner" },
  { accountId: "bea", name: "Bea", role: "member" },
  { accountId: "cem", name: "Cem", role: "member" },
  { accountId: "gus", name: "Gus", role: "guest" },
] as const;

function openStore(): SqliteStore {
  const store = openNodeSqliteStore(":memory:");
  onTestFinished(() => store.close());
  return store;
}

async function openWorkspace(store = openStore()) {
  let now = 1_000;
  let rosterVersion = 0;
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    now: () => now,
    modules: [createTasksWorkspaceModule()],
  });
  const roster = (...accountIds: string[]) =>
    kernel.applyRosterSnapshot({
      workspaceId: "payments",
      workspaceKey: "PAY",
      deletedAt: null,
      rosterVersion: ++rosterVersion,
      members: PEOPLE.filter(({ accountId }) => accountIds.includes(accountId)),
    });
  await roster("ada", "bea", "cem", "gus");
  const mutate = (accountId: string, type: string, payload: unknown) =>
    kernel.executeMutation({ type, payload, accountId, mutationId: crypto.randomUUID() });
  return {
    kernel,
    roster,
    mutate,
    comment: (accountId: string, id: string) =>
      mutate(accountId, "comments.post", {
        id,
        subject: { kind: "task", id: "task" },
        body: "Why?",
      }),
    setFollowing: (accountId: string, following: boolean) =>
      mutate(accountId, "tasks.setFollowing", { taskId: "task", following }),
    /** Who follows which Task, as a Guest's new replica has it. */
    async followers(taskId = "task") {
      const pulled = await kernel.pull({ accountId: "gus", sinceSeq: 0 });
      if (pulled.mode !== "snapshot") throw new Error("Expected a snapshot.");
      return pulled.collections
        .find(({ collection }) => collection === "task_followers")
        ?.items.flatMap((row) => (row["taskId"] === taskId ? [row["accountId"]] : []));
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

it("makes the creator, every owner and everyone who comments follow a Task", async () => {
  const f = await openWorkspace();
  await f.mutate("ada", "tasks.create", {
    id: "task",
    title: "Pay suppliers",
    assignee: { kind: "member", accountId: "bea" },
  });
  expect(await f.followers()).toEqual(["ada", "bea"]);
  await f.mutate("ada", "tasks.update", {
    id: "task",
    assignee: { kind: "member", accountId: "cem" },
  });
  expect(await f.followers()).toEqual(["ada", "bea", "cem"]);
  const { seq } = await f.mutate("ada", "tasks.update", { id: "task", assignee: null });
  await f.comment("gus", "why");
  await f.comment("gus", "again");
  expect(await f.followers()).toEqual(["ada", "bea", "cem", "gus"]);

  // Everyone hears of a new follower once, and of nothing else that changed.
  const pulled = await f.kernel.pull({ accountId: "bea", sinceSeq: seq });
  if (pulled.mode !== "delta") throw new Error("Expected a delta.");
  expect(pulled.changes.filter(({ collection }) => collection === "task_followers")).toMatchObject([
    {
      op: "upsert",
      entityId: "task:gus",
      payload: { id: "task:gus", taskId: "task", accountId: "gus" },
    },
  ]);
});

it("makes people follow a Task when a comment names them for the first time", async () => {
  const f = await openWorkspace();
  const naming = (...ids: string[]) => ids.map((id) => `[@${id}](sigo://member/${id})`).join(" ");
  await f.mutate("ada", "tasks.create", { id: "task", title: "Pay suppliers" });
  await f.mutate("ada", "comments.post", {
    id: "why",
    subject: { kind: "task", id: "task" },
    body: naming("bea"),
  });
  expect(await f.followers()).toEqual(["ada", "bea"]);

  // An edit adds the new ones. Who stopped stays out, named before or not.
  await f.setFollowing("bea", false);
  await f.setFollowing("cem", false);
  const body = naming("bea", "cem", "gus", "stranger");
  await f.mutate("ada", "comments.edit", { id: "why", body });
  expect(await f.followers()).toEqual(["ada", "gus"]);
});

it("makes people follow the Tasks that a batch creates or gives them", async () => {
  const f = await openWorkspace();
  await f.mutate("ada", "tasks.createMany", {
    tasks: [
      { id: "task", title: "Pay suppliers" },
      { id: "other", title: "Refund", assignee: { kind: "member", accountId: "bea" } },
    ],
  });
  expect(await f.followers()).toEqual(["ada"]);
  expect(await f.followers("other")).toEqual(["ada", "bea"]);
  await f.mutate("ada", "tasks.updateMany", {
    ids: ["task", "other"],
    patch: { assignee: { kind: "member", accountId: "cem" } },
  });
  expect(await f.followers()).toEqual(["ada", "cem"]);
  expect(await f.followers("other")).toEqual(["ada", "bea", "cem"]);
});

it("keeps a person who stopped out until they follow the Task again", async () => {
  const f = await openWorkspace();
  await f.mutate("ada", "tasks.create", {
    id: "task",
    title: "Pay suppliers",
    assignee: { kind: "member", accountId: "bea" },
  });
  const stopped = await f.setFollowing("bea", false);
  expect(stopped.result).toEqual({ following: false });
  // Saying no before there was a reason to follow counts as well.
  await f.setFollowing("cem", false);

  await f.comment("bea", "why");
  await f.comment("cem", "because");
  await f.mutate("ada", "tasks.update", {
    id: "task",
    assignee: { kind: "member", accountId: "cem" },
  });
  await f.mutate("ada", "tasks.update", {
    id: "task",
    assignee: { kind: "member", accountId: "bea" },
  });
  expect(await f.followers()).toEqual(["ada"]);

  await f.setFollowing("bea", true);
  await f.setFollowing("gus", true);
  expect(await f.followers()).toEqual(["ada", "bea", "gus"]);
});

it("tells a replica that is behind who follows and who stopped", async () => {
  const f = await openWorkspace();
  const { seq } = await f.mutate("ada", "tasks.create", { id: "task", title: "Pay suppliers" });
  await f.setFollowing("gus", true);
  await f.setFollowing("gus", true);
  await f.setFollowing("ada", false);
  await f.setFollowing("ada", false);
  expect(await f.kernel.pull({ accountId: "bea", sinceSeq: seq })).toMatchObject({
    mode: "delta",
    changes: [
      { collection: "task_followers", op: "upsert", entityId: "task:gus" },
      { collection: "task_followers", op: "delete", entityId: "task:ada" },
    ],
  });
});

it("follows nothing for a person who left, also after they come back", async () => {
  const f = await openWorkspace();
  await f.mutate("ada", "tasks.create", {
    id: "task",
    title: "Pay suppliers",
    assignee: { kind: "member", accountId: "bea" },
  });
  const { seq } = await f.mutate("bea", "tasks.create", { id: "other", title: "Refund" });
  await f.setFollowing("cem", false);
  await f.roster("ada", "gus");
  expect(await f.followers()).toEqual(["ada"]);
  expect(await f.followers("other")).toEqual([]);
  const pulled = await f.kernel.pull({ accountId: "gus", sinceSeq: seq });
  if (pulled.mode !== "delta") throw new Error("Expected a delta.");
  const dropped = pulled.changes.filter(({ collection }) => collection === "task_followers");
  expect(dropped.map(({ op, entityId }) => `${op} ${entityId}`).toSorted()).toEqual([
    "delete other:bea",
    "delete task:bea",
  ]);

  await f.roster("ada", "bea", "cem", "gus");
  expect(await f.followers()).toEqual(["ada"]);
  // They start anew, so what they said before they left does not count.
  await f.comment("cem", "back");
  expect(await f.followers()).toEqual(["ada", "cem"]);
});

it("refuses to follow a deleted Task, and brings its followers back with it", async () => {
  const f = await openWorkspace();
  await f.mutate("ada", "tasks.create", { id: "task", title: "Pay suppliers" });
  await f.mutate("ada", "tasks.delete", { id: "task" });
  await expect(f.setFollowing("bea", true)).rejects.toMatchObject({ code: "CONFLICT" });
  await f.mutate("ada", "tasks.restore", { id: "task" });
  expect(await f.followers()).toEqual(["ada"]);
  await expect(
    f.mutate("bea", "tasks.setFollowing", { taskId: "nowhere", following: true }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(
    f.mutate("bea", "tasks.setFollowing", { taskId: "task", following: true, accountId: "ada" }),
  ).rejects.toMatchObject({ code: "INVALID_MUTATION" });
});

it("drops the followers of a Task that is purged", async () => {
  const f = await openWorkspace();
  await f.mutate("ada", "tasks.create", { id: "task", title: "Pay suppliers" });
  await f.setFollowing("bea", false);
  const { seq } = await f.mutate("ada", "tasks.delete", { id: "task" });
  f.advance(30 * 24 * 60 * 60 * 1000 - 1);
  await f.kernel.onAlarm();
  expect(await f.followers()).toEqual(["ada"]);
  f.advance(2);
  await f.kernel.onAlarm();
  expect(await f.followers()).toEqual([]);
  expect(await f.kernel.pull({ accountId: "bea", sinceSeq: seq })).toMatchObject({
    changes: expect.arrayContaining([
      expect.objectContaining({
        collection: "task_followers",
        op: "delete",
        entityId: "task:ada",
      }),
    ]),
  });
});

it("makes creators, owners and commenters of existing Tasks follow them, except those who left", async () => {
  const store = openStore();
  const before = await openWorkspace(store);
  await before.mutate("ada", "tasks.create", {
    id: "task",
    title: "Pay",
    assignee: { kind: "member", accountId: "bea" },
  });
  await before.comment("gus", "why");
  await before.comment("ada", "because");
  await before.mutate("cem", "tasks.create", { id: "other", title: "Refund" });
  await before.roster("ada", "bea", "gus");
  // As it was before anybody could follow a Task.
  store.exec(`
    CREATE TEMP VIEW task_comment_threads AS SELECT id,subject_id AS task_id FROM comment_threads;
    CREATE TEMP VIEW task_comments AS SELECT * FROM comments;
    DROP TABLE task_followers;
    UPDATE tasks SET assignee = json_extract(assignee, '$.accountId');
    ALTER TABLE tasks RENAME COLUMN assignee TO owner_id;
  `);
  store.run("DELETE FROM schema_migrations WHERE namespace = 'tasks' AND version = 34");
  runNamespaceMigrations(store, [TASKS_DO_MIGRATIONS], { allowUnregisteredObjects: true });
  store.exec(`
    DROP VIEW task_comment_threads;
    DROP VIEW task_comments;
    ALTER TABLE tasks RENAME COLUMN owner_id TO assignee;
    UPDATE tasks SET assignee = json_object('kind', 'member', 'accountId', assignee)
      WHERE assignee IS NOT NULL;
  `);

  const after = await openWorkspace(store);
  expect(await after.followers()).toEqual(["ada", "bea", "gus"]);
  expect(await after.followers("other")).toEqual([]);
});
