import { followerSchema } from "@sigo/comments/contract";
import { openNodeSqliteStore, runNamespaceMigrations, type SqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel, WORKSPACE_STORE_KERNEL_MIGRATIONS } from "@sigo/workspaces/server";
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
      mutate(accountId, "comments.setFollowing", {
        subject: { kind: "task", id: "task" },
        following,
      }),
    /** Who follows which Task, as a Guest's new replica has it. */
    async followers(taskId = "task") {
      const pulled = await kernel.pull({ accountId: "gus", sinceSeq: 0 });
      if (pulled.mode !== "snapshot") throw new Error("Expected a snapshot.");
      return pulled.collections
        .find(({ collection }) => collection === "comment_followers")
        ?.items.flatMap((row) =>
          followerSchema.parse(row).subject.id === taskId ? [row["accountId"]] : [],
        );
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
  expect(
    pulled.changes.filter(({ collection }) => collection === "comment_followers"),
  ).toMatchObject([
    {
      op: "upsert",
      entityId: "task:task:gus",
      payload: { id: "task:task:gus", subject: { kind: "task", id: "task" }, accountId: "gus" },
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
      { collection: "comment_followers", op: "upsert", entityId: "task:task:gus" },
      { collection: "comment_followers", op: "delete", entityId: "task:task:ada" },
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
  const dropped = pulled.changes.filter(({ collection }) => collection === "comment_followers");
  expect(dropped.map(({ op, entityId }) => `${op} ${entityId}`).toSorted()).toEqual([
    "delete task:other:bea",
    "delete task:task:bea",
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
    f.mutate("bea", "comments.setFollowing", {
      subject: { kind: "task", id: "nowhere" },
      following: true,
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(
    f.mutate("bea", "comments.setFollowing", {
      subject: { kind: "task", id: "task" },
      following: true,
      accountId: "ada",
    }),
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
        collection: "comment_followers",
        op: "delete",
        entityId: "task:task:ada",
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
    DROP TABLE comment_followers;
    DROP TABLE comment_update_items;
    DROP TABLE comment_mention_outbox;
    DELETE FROM schema_migrations WHERE namespace='comments' AND version=2;
    DELETE FROM ws_counters WHERE name='comment_mention_summary';
    DELETE FROM schema_migrations WHERE namespace='tasks' AND version IN (37,38);
    CREATE TABLE task_comments AS SELECT id,thread_id,author_id FROM comments;
    UPDATE tasks SET assignee = json_extract(assignee, '$.accountId');
    ALTER TABLE tasks RENAME COLUMN assignee TO owner_id;
  `);
  store.run("DELETE FROM schema_migrations WHERE namespace = 'tasks' AND version = 34");
  runNamespaceMigrations(store, [TASKS_DO_MIGRATIONS], { allowUnregisteredObjects: true });
  store.exec(`
    DROP VIEW task_comment_threads;
    DROP TABLE task_comments;
    ALTER TABLE tasks RENAME COLUMN owner_id TO assignee;
    UPDATE tasks SET assignee = json_object('kind', 'member', 'accountId', assignee)
      WHERE assignee IS NOT NULL;
  `);

  const after = await openWorkspace(store);
  expect(await after.followers()).toEqual(["ada", "bea", "gus"]);
  expect(await after.followers("other")).toEqual([]);
});

it("keeps followers and unread mentions across the subject migration and republishes summaries", async () => {
  const store = openStore();
  runNamespaceMigrations(store, [WORKSPACE_STORE_KERNEL_MIGRATIONS, TASKS_DO_MIGRATIONS]);
  store.exec(`
    INSERT INTO ws_counters VALUES ('task_mention_summary',8);
    INSERT INTO task_mention_outbox VALUES ('bea',8);
    INSERT INTO ws_alarms VALUES ('tasks:mention-summary',1000);
    INSERT INTO tasks(id,number,title,created_by,created_at,updated_at) VALUES ('task',1,'Pay','ada',1,1);
    INSERT INTO task_followers VALUES ('task','ada',1), ('task','bea',0);
    INSERT INTO task_comment_threads(id,task_id) VALUES ('reply','task');
    INSERT INTO task_comments(id,thread_id,body,author_id,created_at,excerpt)
      VALUES ('reply','reply','Hello','gus',2,'Hello');
    INSERT INTO task_comment_mentions VALUES ('reply','member','ada',2,1);
    INSERT INTO task_update_items(seq,account_id,task_id,kind,comment_id,follows,is_mention,at)
      VALUES (42,'ada','task','comment','reply',1,1,2);
  `);
  const published: unknown[] = [];
  let alarm: number | null = null;
  const kernel = new WorkspaceStoreKernel({
    store,
    verifyOutgoing: true,
    alarmScheduler: {
      setAlarm: (at) => Promise.resolve(void (alarm = at)),
      deleteAlarm: () => Promise.resolve(void (alarm = null)),
      getAlarm: () => Promise.resolve(alarm),
    },
    modules: [
      createTasksWorkspaceModule({
        publishMentions: (_, rows) => {
          published.push(...rows);
          return Promise.resolve();
        },
      }),
    ],
  });
  await kernel.migrateAndSyncAlarms();
  expect(alarm).toBe(0);
  await kernel.applyRosterSnapshot({
    workspaceId: "payments",
    workspaceKey: "PAY",
    deletedAt: null,
    rosterVersion: 1,
    members: PEOPLE,
  });
  const snapshot = await kernel.pull({ accountId: "ada", sinceSeq: 0 });
  if (snapshot.mode !== "snapshot") throw new Error("Expected a snapshot.");
  const items = (name: string) =>
    snapshot.collections.find((row) => row.collection === name)?.items;
  const subject = { kind: "task", id: "task" };
  expect(items("comment_followers")).toMatchObject([{ subject, accountId: "ada" }]);
  expect(items("comment_updates")).toMatchObject([
    { subject, through: 42, waiting: { reason: "mention", since: 2 } },
  ]);
  await kernel.onAlarm();
  expect(published).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ accountId: "bea", revision: 8, waiting: null }),
      expect.objectContaining({
        accountId: "ada",
        revision: 9,
        waiting: {
          total: 1,
          items: [
            expect.objectContaining({
              subject: { ...subject, title: "Pay", number: 1 },
              commentId: "reply",
            }),
          ],
        },
      }),
    ]),
  );
});
