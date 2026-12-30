import { isSubjectUpdate, subjectUpdateSchema, type SubjectUpdate } from "@sigo/comments/contract";
import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { syncChangeFor, WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it, onTestFinished } from "vitest";

import { createTasksWorkspaceModule } from "./server.ts";

const PEOPLE = [
  { accountId: "ada", name: "Ada", role: "owner" },
  { accountId: "bea", name: "Bea", role: "member" },
  { accountId: "cem", name: "Cem", role: "member" },
  { accountId: "gus", name: "Gus", role: "guest" },
] as const;
type Broadcast = Parameters<typeof syncChangeFor>[0];

const naming = (...ids: string[]) => ids.map((id) => `[@${id}](sigo://member/${id})`).join(" ");

async function openWorkspace() {
  const store = openNodeSqliteStore(":memory:");
  onTestFinished(() => store.close());
  let now = 1_000;
  let rosterVersion = 0;
  const broadcasts: Broadcast[] = [];
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    now: () => now,
    modules: [createTasksWorkspaceModule()],
    onBroadcastChanges: (changes) => broadcasts.push(...changes),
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
  const mutate = (
    accountId: string,
    type: string,
    payload: unknown,
    mutationId: string = crypto.randomUUID(),
  ) => {
    now += 1_000;
    return kernel.executeMutation({ type, payload, accountId, mutationId });
  };
  /** What is new for a person, as a new replica of theirs has it. */
  const updates = async (accountId: string) => {
    const pulled = await kernel.pull({ accountId, sinceSeq: 0 });
    if (pulled.mode !== "snapshot") throw new Error("Expected a snapshot.");
    const found = pulled.collections.find(({ collection }) => collection === "comment_updates");
    return (found?.items ?? []) as unknown as SubjectUpdate[];
  };
  const changesFor = async (accountId: string, sinceSeq: number) => {
    const pulled = await kernel.pull({ accountId, sinceSeq });
    if (pulled.mode !== "delta") throw new Error("Expected a delta.");
    return pulled.changes;
  };
  const read = async (accountId: string, taskId = "task", mutationId?: string) => {
    const update = (await updates(accountId)).find(({ subject }) => subject.id === taskId);
    if (!update) throw new Error("Nothing to read.");
    const payload = { subjects: [{ kind: "task", id: taskId }], through: update.through };
    return mutate(accountId, "comments.markUpdatesRead", payload, mutationId);
  };
  await mutate("ada", "tasks.create", { id: "task", title: "Pay suppliers" });
  return {
    store,
    kernel,
    roster,
    mutate,
    updates,
    changesFor,
    read,
    broadcasts,
    comment: (accountId: string, id: string, body = "Why?", more: object = {}) =>
      mutate(accountId, "comments.post", {
        id,
        subject: { kind: "task", id: "task" },
        body,
        ...more,
      }),
    reply: (accountId: string, id: string, threadId: string, body = "Because", more: object = {}) =>
      mutate(accountId, "comments.post", { id, threadId, body, ...more }),
    follow: (accountId: string, following = true) =>
      mutate(accountId, "comments.setFollowing", {
        subject: { kind: "task", id: "task" },
        following,
      }),
    advance: (ms: number) => {
      now += ms;
    },
  };
}

it("tells followers of a comment, and not the person who wrote it", async () => {
  const f = await openWorkspace();
  await f.follow("gus");
  await f.comment("bea", "why", "Only **Safari 17** is affected.\n\nMore below.");
  const expected = {
    id: "task:task",
    subject: { kind: "task", id: "task" },
    waiting: null,
    at: 4_000,
    firstCommentId: "why",
    through: expect.any(Number),
    news: {
      kind: "comment",
      actorId: "bea",
      actorName: "Bea",
      via: null,
      commentId: "why",
      excerpt: "Only Safari 17 is affected.",
    },
  };
  expect(await f.updates("ada")).toEqual([expected]);
  expect(await f.updates("gus")).toHaveLength(1);
  expect(await f.updates("bea")).toEqual([]);
  expect(await f.updates("cem")).toEqual([]);
});

it("tells a person what their own coding agent wrote for them", async () => {
  const f = await openWorkspace();
  await f.comment("ada", "done", `${naming("ada")} the refund works`, { via: "Codex" });
  expect(await f.updates("ada")).toMatchObject([
    {
      waiting: { reason: "mention", since: expect.any(Number) },
      news: { actorId: "ada", via: "Codex", excerpt: "@ada the refund works" },
    },
  ]);
  // Only what it writes. A status that it sets is the person's own change.
  await f.read("ada");
  await f.mutate("ada", "tasks.update", {
    id: "task",
    statusId: "status_in_progress",
    via: "Codex",
  });
  expect(await f.updates("ada")).toEqual([]);
});

it("tells followers of a new status, until it is back where they knew it", async () => {
  const f = await openWorkspace();
  await f.mutate("ada", "tasks.update", { id: "task", statusId: "status_planned" });
  await f.mutate("bea", "tasks.update", { id: "task", priority: "high", title: "Pay them" });
  expect(await f.updates("ada")).toEqual([]);
  await f.mutate("bea", "tasks.update", { id: "task", statusId: "status_in_progress" });
  await f.mutate("cem", "tasks.update", { id: "task", statusId: "status_canceled" });
  expect(await f.updates("ada")).toMatchObject([
    { firstCommentId: null, news: { kind: "status", actorId: "cem", actorName: "Cem" } },
  ]);
  await f.mutate("bea", "tasks.update", { id: "task", statusId: "status_planned" });
  expect(await f.updates("ada")).toEqual([]);
  // Who sets the status themselves has nothing left to hear about it.
  await f.mutate("bea", "tasks.update", { id: "task", statusId: "status_in_progress" });
  await f.mutate("ada", "tasks.update", { id: "task", statusId: "status_canceled" });
  expect(await f.updates("ada")).toEqual([]);
});

it("tells the person who gets a Task, until it is taken from them", async () => {
  const f = await openWorkspace();
  await f.mutate("ada", "tasks.create", {
    id: "given",
    title: "Refund",
    assignee: { kind: "member", accountId: "bea" },
  });
  await f.mutate("ada", "tasks.updateMany", {
    ids: ["task"],
    patch: { assignee: { kind: "member", accountId: "bea" } },
  });
  expect(await f.updates("bea")).toMatchObject([
    {
      id: "task:given",
      waiting: { reason: "assignment", since: 3_000 },
      news: { kind: "owner", actorId: "ada" },
    },
    {
      id: "task:task",
      waiting: { reason: "assignment", since: 4_000 },
      news: { kind: "owner", actorId: "ada" },
    },
  ]);
  await f.mutate("ada", "tasks.update", {
    id: "task",
    assignee: { kind: "member", accountId: "cem" },
  });
  expect(await f.updates("bea")).toMatchObject([{ id: "task:given" }]);
  // Taking a Task oneself is no news.
  await f.mutate("bea", "tasks.update", {
    id: "task",
    assignee: { kind: "member", accountId: "bea" },
  });
  expect(await f.updates("bea")).toMatchObject([{ id: "task:given" }]);
  expect(await f.updates("cem")).toEqual([]);
});

it("keeps an assignment ahead of ordinary news until read or unassigned", async () => {
  const f = await openWorkspace();
  const assignee = { kind: "member", accountId: "bea" };
  await f.mutate("ada", "tasks.update", { id: "task", assignee });
  await f.comment("cem", "why");
  const assigned = {
    waiting: { reason: "assignment", since: 3_000 },
    news: { kind: "owner", actorId: "ada" },
  };
  expect(await f.updates("bea")).toMatchObject([assigned]);
  await f.comment("cem", "you", naming("bea"));
  expect(await f.updates("bea")).toMatchObject([{ waiting: { reason: "mention", since: 5_000 } }]);
  await f.reply("bea", "answer", "you");
  expect(await f.updates("bea")).toMatchObject([assigned]);
  await f.mutate("ada", "tasks.update", { id: "task", assignee: null });
  expect(await f.updates("bea")).toMatchObject([{ waiting: null, news: { commentId: "why" } }]);
  await f.read("bea");
  await f.mutate("bea", "tasks.update", { id: "task", assignee, via: "Codex" });
  expect(await f.updates("bea")).toEqual([]);
});

it("tells somebody who stopped following only that they are named", async () => {
  const f = await openWorkspace();
  await f.follow("ada", false);
  await f.follow("bea", false);
  await f.comment("cem", "why", "No names");
  await f.mutate("cem", "tasks.update", {
    id: "task",
    statusId: "status_in_progress",
    assignee: { kind: "member", accountId: "bea" },
  });
  expect(await f.updates("ada")).toEqual([]);
  expect(await f.updates("bea")).toEqual([]);
  await f.comment("cem", "you", naming("ada"));
  expect(await f.updates("ada")).toMatchObject([
    {
      waiting: { reason: "mention", since: expect.any(Number) },
      firstCommentId: "you",
      news: { commentId: "you" },
    },
  ]);
  expect(await f.updates("bea")).toEqual([]);
});

it("tells of an edit only the people it names for the first time", async () => {
  const f = await openWorkspace();
  await f.follow("gus");
  await f.comment("bea", "why", naming("cem"));
  for (const accountId of ["ada", "cem", "gus"]) await f.read(accountId);
  await f.mutate("bea", "comments.edit", { id: "why", body: naming("cem", "gus", "bea") });
  expect(await f.updates("ada")).toEqual([]);
  expect(await f.updates("cem")).toEqual([]);
  expect(await f.updates("bea")).toEqual([]);
  expect(await f.updates("gus")).toMatchObject([
    {
      waiting: { reason: "mention", since: expect.any(Number) },
      news: { excerpt: "@cem @gus @bea" },
    },
  ]);
  // Without the name it is no mention any more, and they had read the comment.
  await f.mutate("bea", "comments.edit", { id: "why", body: "Never mind" });
  expect(await f.updates("gus")).toMatchObject([
    { waiting: null, news: { excerpt: "Never mind" } },
  ]);
});

it("puts a mention before what came later, and starts at the first new comment of the page", async () => {
  const f = await openWorkspace();
  await f.comment("bea", "first");
  await f.comment("bea", "second");
  await f.read("ada");
  await f.reply("bea", "in-second", "second", naming("ada"));
  await f.reply("bea", "in-first", "first", "Later");
  await f.mutate("bea", "tasks.update", { id: "task", statusId: "status_in_progress" });
  expect(await f.updates("ada")).toMatchObject([
    {
      waiting: { reason: "mention", since: expect.any(Number) },
      news: { commentId: "in-second" },
      firstCommentId: "in-first",
    },
  ]);
});

it("says since when somebody waits, and shows the latest that they wrote", async () => {
  const f = await openWorkspace();
  await f.comment("bea", "why", naming("ada"));
  await f.reply("bea", "still", "why", naming("ada"));
  await f.reply("bea", "plain", "why", "Never mind the tone");
  expect(await f.updates("ada")).toMatchObject([
    { waiting: { reason: "mention", since: 3_000 }, at: 4_000, news: { commentId: "still" } },
  ]);
});

it("settles a thread for the person who replies to it, and not for their agent", async () => {
  const f = await openWorkspace();
  await f.comment("bea", "why", naming("ada"));
  await f.comment("cem", "other");
  await f.reply("ada", "by-agent", "why", "Working on it", { via: "Codex" });
  expect(await f.updates("ada")).toMatchObject([
    { waiting: { reason: "mention", since: expect.any(Number) } },
  ]);
  await f.reply("ada", "because", "why");
  expect(await f.updates("ada")).toMatchObject([
    { waiting: null, firstCommentId: "other", news: { commentId: "other" } },
  ]);
});

it("reads what a person was shown on every device, and nothing newer", async () => {
  const f = await openWorkspace();
  const { seq } = await f.comment("bea", "why");
  const [shown] = await f.updates("ada");
  await f.comment("bea", "again");
  const payload = {
    subjects: [
      { kind: "task", id: "task" },
      { kind: "task", id: "gone" },
    ],
    through: shown?.through,
  };
  await f.mutate("ada", "comments.markUpdatesRead", payload);
  expect(await f.updates("ada")).toMatchObject([{ firstCommentId: "again" }]);

  const { seq: readAt } = await f.read("ada");
  expect(await f.updates("ada")).toEqual([]);
  const own = (await f.changesFor("ada", seq)).filter(
    ({ collection }) => collection === "comment_updates",
  );
  expect(own.at(-1)).toMatchObject({ op: "delete", entityId: "task:task", seq: readAt });
  // Reading again changes nothing.
  await f.mutate("ada", "comments.markUpdatesRead", payload);
  expect(await f.changesFor("ada", readAt)).toEqual([]);
});

it("undoes a reading for its person only", async () => {
  const f = await openWorkspace();
  await f.comment("bea", "why");
  await f.read("ada", "task", "read-1");
  await f.mutate("bea", "comments.undoMarkUpdatesRead", { operationId: "read-1" });
  expect(await f.updates("ada")).toEqual([]);
  await f.comment("bea", "again");
  await f.mutate("ada", "comments.undoMarkUpdatesRead", { operationId: "read-1" });
  expect(await f.updates("ada")).toMatchObject([
    { firstCommentId: "why", news: { commentId: "again" } },
  ]);
});

it("takes the text of a deleted comment out of every row, also those that were read", async () => {
  const f = await openWorkspace();
  const { seq } = await f.comment("bea", "secret", "The password is hunter2");
  await f.follow("gus");
  await f.comment("bea", "kept", "Kept");
  await f.read("ada");
  await f.comment("cem", "new", "hunter3");
  const before = (await f.changesFor("ada", seq - 2)).map((change) => change.seq);

  const deleted = await f.mutate("bea", "comments.delete", { id: "secret" });
  await f.mutate("cem", "comments.delete", { id: "new" });
  expect(deleted.changes.length).toBeGreaterThan(0);
  const stored = JSON.stringify([
    f.store.all("SELECT payload FROM ws_changes"),
    f.store.all("SELECT result_json, changes_json FROM ws_mutations"),
  ]);
  expect(stored).not.toContain("hunter");
  expect(stored).toContain("Kept");
  expect(await f.updates("ada")).toEqual([]);
  expect(await f.updates("gus")).toMatchObject([{ firstCommentId: "kept" }]);
  // A replica that is behind still gets every number.
  const after = (await f.changesFor("ada", seq - 2)).map((change) => change.seq);
  expect(after.slice(0, before.length)).toEqual(before);
  expect(after).toEqual(after.map((_, index) => (after[0] ?? 0) + index));

  await f.mutate("cem", "comments.restore", { id: "new" });
  expect(await f.updates("ada")).toMatchObject([{ news: { excerpt: "hunter3" } }]);
  await f.mutate("cem", "comments.delete", { id: "new" });
  f.advance(31 * 24 * 60 * 60 * 1000);
  await f.kernel.onAlarm();
  expect(f.store.all("SELECT excerpt FROM comments WHERE id IN ('secret', 'new')")).toEqual([
    { excerpt: null },
    { excerpt: null },
  ]);
});

it("gives everyone the changed start of an edited comment", async () => {
  const f = await openWorkspace();
  const { seq } = await f.comment("bea", "why", "Typo");
  await f.mutate("bea", "comments.edit", { id: "why", body: "x".repeat(400) });
  const row = (await f.changesFor("ada", seq)).find(
    ({ collection }) => collection === "comment_updates",
  );
  expect(row).toMatchObject({
    op: "upsert",
    payload: { news: { excerpt: `${"x".repeat(159)}…` } },
  });
});

it("hides the news of a deleted Task and brings it back with the Task", async () => {
  const f = await openWorkspace();
  const { seq } = await f.comment("bea", "why");
  await f.mutate("cem", "tasks.delete", { id: "task" });
  expect(await f.updates("ada")).toEqual([]);
  const gone = await f.changesFor("ada", seq);
  expect(gone.filter(({ collection }) => collection === "comment_updates")).toMatchObject([
    { op: "delete", entityId: "task:task" },
  ]);
  await f.mutate("cem", "tasks.restore", { id: "task" });
  expect(await f.updates("ada")).toMatchObject([{ firstCommentId: "why" }]);
});

it("keeps nothing for a person who left, also after they come back", async () => {
  const f = await openWorkspace();
  await f.follow("bea");
  const { seq } = await f.comment("ada", "why");
  expect(await f.updates("bea")).toHaveLength(1);
  await f.roster("ada", "cem", "gus");
  await f.roster("ada", "bea", "cem", "gus");
  expect(await f.updates("bea")).toEqual([]);
  expect(await f.changesFor("bea", seq)).toContainEqual(
    expect.objectContaining({ collection: "comment_updates", op: "delete", entityId: "task:task" }),
  );
});

it("lets no other member learn what is new for a person, or what they have read", async () => {
  const f = await openWorkspace();
  const { seq: start } = await f.follow("gus");
  f.broadcasts.length = 0;
  const acks = [
    await f.comment("bea", "why", naming("ada")),
    await f.read("ada", "task", "read-1"),
    await f.mutate("ada", "comments.undoMarkUpdatesRead", { operationId: "read-1" }),
    await f.mutate("cem", "tasks.update", {
      id: "task",
      statusId: "status_in_progress",
      assignee: { kind: "member", accountId: "cem" },
    }),
    await f.mutate("bea", "comments.edit", { id: "why", body: `${naming("ada")} now` }),
    await f.mutate("bea", "comments.delete", { id: "why" }),
  ];
  // The person themselves hears of it in all three ways.
  expect((await f.changesFor("ada", start)).some((c) => c.collection === "comment_updates")).toBe(
    true,
  );
  expect(
    f.broadcasts.filter((change) => change.audienceAccountId === "ada").length,
  ).toBeGreaterThan(4);

  const isWithheld = {
    seq: expect.any(Number),
    collection: "withheld",
    op: "delete",
    entityId: "withheld",
    payload: null,
    actorAccountId: null,
    createdAt: expect.any(Number),
  };
  const written = f.broadcasts.filter(({ collection }) => collection === "comment_updates");
  expect(written.every(({ audienceAccountId }) => audienceAccountId !== undefined)).toBe(true);
  const privateSeqs = written
    .filter(({ audienceAccountId }) => audienceAccountId === "ada")
    .map(({ seq }) => seq);
  for (const other of ["bea", "cem", "gus"]) {
    const caughtUp = await f.changesFor(other, start);
    const live = f.broadcasts.map((change) => syncChangeFor(change, other));
    for (const seen of [caughtUp, live]) {
      const withheld = seen.filter(({ seq }) => privateSeqs.includes(seq));
      expect(withheld).toHaveLength(privateSeqs.length);
      for (const change of withheld) expect(change).toEqual(isWithheld);
    }
    // Gus follows the Task as well. Nothing in his replica says that a row is not his.
    for (const row of await f.updates(other)) expect(row.news.actorId).not.toBe(other);
  }
  for (const [index, actor] of ["bea", "ada", "ada", "cem", "bea", "bea"].entries()) {
    if (actor === "ada") continue;
    const seen = acks[index]?.changes.filter(({ seq }) => privateSeqs.includes(seq)) ?? [];
    expect(seen.length).toBeGreaterThan(0);
    for (const change of seen) expect(change).toEqual(isWithheld);
    expect(JSON.stringify(acks[index]?.result)).not.toContain("through");
  }
});

it("answers a repeated mutation without the rows of others", async () => {
  const f = await openWorkspace();
  const payload = { id: "why", subject: { kind: "task", id: "task" }, body: naming("ada") };
  await f.mutate("bea", "comments.post", payload, "post-1");
  const again = await f.mutate("bea", "comments.post", payload, "post-1");
  expect(again.deduplicated).toBe(true);
  expect(again.changes.map(({ collection }) => collection)).toContain("withheld");
  expect(again.changes.map(({ collection }) => collection)).not.toContain("comment_updates");
});

it("reads a row without Zod as the contract does", () => {
  const by = { actorId: "bea", actorName: null, via: "Codex" };
  const comment = { kind: "comment", ...by, commentId: "why", excerpt: "" };
  const row = {
    id: "task:task",
    subject: { kind: "task", id: "task" },
    waiting: null,
    at: 0,
    firstCommentId: null,
    through: 1,
  };
  const rows: unknown[] = [
    { ...row, news: comment },
    { ...row, firstCommentId: "why", news: { kind: "status", ...by, actorName: "Bea", via: null } },
    { ...row, news: { kind: "owner", ...by } },
    null,
    { ...row },
    { ...row, id: "", news: comment },
    { ...row, id: "x".repeat(65), news: comment },
    { ...row, news: { ...comment, actorId: "x".repeat(129) } },
    { ...row, through: 0, news: comment },
    { ...row, at: 1.5, news: comment },
    { ...row, at: 2 ** 53, news: comment },
    { ...row, firstCommentId: 1, news: comment },
    { ...row, waiting: false, news: comment },
    { ...row, news: { ...comment, excerpt: null } },
    { ...row, news: { ...comment, via: undefined } },
    { ...row, news: { kind: "status", actorName: null, via: null } },
    { ...row, news: { kind: "later", ...by } },
  ];
  const read = rows.map((raw) => isSubjectUpdate(raw));
  expect(read).toEqual(rows.map((raw) => subjectUpdateSchema.safeParse(raw).success));
  expect(read.filter(Boolean)).toHaveLength(3);
});
