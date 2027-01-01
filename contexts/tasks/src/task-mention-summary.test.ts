import type { PublishMentionSummaries, WaitingAlert } from "@sigo/comments/server";
import { openNodeSqliteStore } from "@sigo/sqlite-store";
import type { WaitingMention, WaitingSummary } from "@sigo/workspaces/contract";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it, onTestFinished } from "vitest";

import { taskContextSchema } from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";

const PEOPLE = [
  { accountId: "ada", name: "Ada", role: "owner" },
  { accountId: "bea", name: "Bea", role: "member" },
] as const;
const NAMES_ADA = "[@Ada](sigo://member/ada)";

async function openWorkspace() {
  const store = openNodeSqliteStore(":memory:");
  onTestFinished(() => store.close());
  let now = 1_000;
  let rosterVersion = 0;
  let alarm: number | null = null;
  /** What the account Inbox has, as D1 keeps it. */
  const published = new Map<string, WaitingMention | null>();
  let publish: PublishMentionSummaries = (_workspaceId, summaries) => {
    for (const { accountId, waiting } of summaries)
      published.set(accountId, waiting?.items[0] ?? null);
    return Promise.resolve();
  };
  const publishAsNow = publish;
  let writes = 0;
  const alerts: WaitingAlert[] = [];
  let unavailable = false;
  let duringSend: (() => Promise<void>) | undefined;
  const start = () =>
    new WorkspaceStoreKernel({
      verifyOutgoing: true,
      store,
      now: () => now,
      modules: [
        createTasksWorkspaceModule({
          resolveEnvironment: () => Promise.resolve({ accountId: "ada", name: "Ada's Computer" }),
          sendAlert: (alert) => {
            if (unavailable) return Promise.reject(new Error("Unavailable"));
            alerts.push(alert);
            return duringSend?.() ?? Promise.resolve();
          },
          publishMentions: (...input) => {
            writes += 1;
            return publish(...input);
          },
        }),
      ],
      alarmScheduler: {
        setAlarm: (at) => Promise.resolve(void (alarm = at)),
        deleteAlarm: () => Promise.resolve(void (alarm = null)),
        getAlarm: () => Promise.resolve(alarm),
      },
    });
  let kernel = start();
  const roster = (
    deletedAt: number | null = null,
    accountIds: readonly string[] = ["ada", "bea"],
  ) =>
    kernel.applyRosterSnapshot({
      workspaceId: "payments",
      workspaceKey: "PAY",
      deletedAt,
      rosterVersion: ++rosterVersion,
      members: PEOPLE.filter(({ accountId }) => accountIds.includes(accountId)),
    });
  await roster();
  const send = (accountId: string, type: string, payload: object) => {
    now += 1_000;
    return kernel.executeMutation({
      accountId,
      mutationId: crypto.randomUUID(),
      type,
      payload,
    });
  };
  for (const id of ["task", "other"]) await send("ada", "tasks.create", { id, title: `Pay ${id}` });
  return {
    kernel,
    restart: () => {
      kernel = start();
    },
    alerts,
    duringSend: (fn: () => Promise<void>) => {
      duringSend = fn;
    },
    outage: (value: boolean) => {
      unavailable = value;
    },
    published,
    roster,
    send,
    writes: () => writes,
    publishWith: (next: PublishMentionSummaries | undefined) => {
      publish = next ?? publishAsNow;
    },
    publishAsNow,
    /** Rings what is due after `ms`. */
    ring: async (ms = 0) => {
      now += ms;
      if (alarm !== null && alarm <= now) await kernel.onAlarm();
    },
  };
}

it("publishes a mention after the comment is posted, and nothing for other news", async () => {
  const w = await openWorkspace();
  await w.send("bea", "comments.post", {
    id: "plain",
    subject: { kind: "task", id: "task" },
    body: "Any news?",
  });
  await w.send("bea", "tasks.update", { id: "task", statusId: "status_in_progress" });
  await w.ring();
  expect(w.writes()).toBe(0);
  await w.send("bea", "comments.post", {
    id: "you",
    subject: { kind: "task", id: "task" },
    body: `${NAMES_ADA} so?`,
  });
  expect(w.published.size).toBe(0);
  await w.ring();
  expect(w.published.get("ada")).toEqual({
    subject: { kind: "task", id: "task", number: 1, title: "Pay task" },
    commentId: "you",
    actorId: "bea",
    via: null,
    excerpt: "@Ada so?",
    at: 6_000,
    since: 6_000,
  });
  expect(w.published.has("bea")).toBe(false);
});

it("publishes what the coding agent of a person writes to them, and not what they write themselves", async () => {
  const w = await openWorkspace();
  await w.send("ada", "comments.post", {
    id: "self",
    subject: { kind: "task", id: "task" },
    body: NAMES_ADA,
  });
  await w.ring();
  expect(w.published.get("ada")).toBeUndefined();
  const body = `${NAMES_ADA} it works`;
  await w.send("ada", "comments.post", {
    id: "agent",
    subject: { kind: "task", id: "task" },
    body,
    via: "Codex",
  });
  await w.ring();
  expect(w.published.get("ada")).toMatchObject({ actorId: "ada", via: "Codex" });
});

it("keeps the oldest fifty subjects and advances the list as they are read", async () => {
  const w = await openWorkspace();
  const inbox = new Map<string, WaitingSummary | null>();
  w.publishWith((_workspaceId, summaries) => {
    for (const { accountId, waiting } of summaries) inbox.set(accountId, waiting);
    return Promise.resolve();
  });
  for (let i = 1; i <= 51; i++) {
    const id = `task-${i}`;
    await w.send("bea", "tasks.create", { id, title: id });
    await w.send("bea", "comments.post", {
      id: `comment-${i}`,
      subject: { kind: "task", id },
      body: NAMES_ADA,
    });
  }
  await w.ring();
  expect(inbox.get("ada")).toMatchObject({ total: 51 });
  expect(inbox.get("ada")?.items.map(({ commentId }) => commentId)).toEqual(
    Array.from({ length: 50 }, (_, i) => `comment-${i + 1}`),
  );
  await w.send("ada", "comments.markUpdatesRead", {
    subjects: [{ kind: "task", id: "task-1" }],
    through: 1_000,
  });
  await w.ring();
  expect(inbox.get("ada")).toMatchObject({ total: 50 });
  expect(inbox.get("ada")?.items.at(-1)?.commentId).toBe("comment-51");
});

it("publishes the Task that waits longest, and the next one when the first is read", async () => {
  const w = await openWorkspace();
  await w.send("bea", "comments.post", {
    id: "a",
    subject: { kind: "task", id: "task" },
    body: NAMES_ADA,
  });
  await w.send("bea", "comments.post", {
    id: "b",
    subject: { kind: "task", id: "other" },
    body: NAMES_ADA,
  });
  await w.send("bea", "comments.post", {
    id: "c",
    subject: { kind: "task", id: "task" },
    body: `${NAMES_ADA} hello?`,
  });
  await w.ring();
  expect(w.published.get("ada")).toMatchObject({ commentId: "c", since: 4_000, at: 6_000 });
  await w.send("ada", "comments.markUpdatesRead", {
    subjects: [{ kind: "task", id: "task" }],
    through: 100,
  });
  await w.ring();
  expect(w.published.get("ada")).toMatchObject({ commentId: "b" });
  await w.send("ada", "comments.post", { id: "d", threadId: "b", body: "Yes" });
  await w.ring();
  expect(w.published.get("ada")).toBeNull();
});

it.each([
  [
    "the comment is deleted",
    ["comments.delete", { id: "you" }],
    ["comments.restore", { id: "you" }],
  ],
  ["the Task is deleted", ["tasks.delete", { id: "task" }], ["tasks.restore", { id: "task" }]],
] as const)("takes a mention back when %s, and gives it back with it", async (_, gone, back) => {
  const w = await openWorkspace();
  await w.send("bea", "comments.post", {
    id: "you",
    subject: { kind: "task", id: "task" },
    body: `${NAMES_ADA} secret`,
  });
  await w.ring();
  await w.send("bea", ...gone);
  await w.ring();
  expect(w.published.get("ada")).toBeNull();
  await w.send("bea", ...back);
  await w.ring();
  expect(w.published.get("ada")).toMatchObject({ commentId: "you" });
});

it("follows an edit of the comment and of the title of its Task", async () => {
  const w = await openWorkspace();
  await w.send("bea", "comments.post", {
    id: "you",
    subject: { kind: "task", id: "task" },
    body: `${NAMES_ADA} secret`,
  });
  await w.send("bea", "comments.edit", { id: "you", body: `${NAMES_ADA} better` });
  await w.ring();
  expect(w.published.get("ada")).toMatchObject({ excerpt: "@Ada better" });
  await w.send("bea", "tasks.update", { id: "task", title: "Pay everyone" });
  await w.ring();
  expect(w.published.get("ada")).toMatchObject({ subject: { title: "Pay everyone" } });
  await w.send("bea", "comments.edit", { id: "you", body: "Never mind" });
  await w.ring();
  expect(w.published.get("ada")).toBeNull();
});

it("publishes again until it works, while comments go on", async () => {
  const w = await openWorkspace();
  w.publishWith(() => Promise.reject(new Error("D1 is away")));
  const posted = await w.send("bea", "comments.post", {
    id: "a",
    subject: { kind: "task", id: "task" },
    body: NAMES_ADA,
  });
  expect(posted.result).toMatchObject({ comment: { id: "a" } });
  await w.ring();
  await w.send("bea", "comments.post", { id: "b", threadId: "a", body: `${NAMES_ADA} there?` });
  await w.ring();
  expect(w.writes()).toBe(2);
  // The store knows all the time.
  const pulled = await w.kernel.pull({ accountId: "ada", sinceSeq: 0 });
  expect(JSON.stringify(pulled)).toContain("@Ada there?");
  await w.ring(1_000);
  expect(w.writes()).toBe(2);
  w.publishWith(undefined);
  await w.ring(60_000);
  expect(w.published.get("ada")).toMatchObject({ commentId: "b" });
  await w.ring(24 * 60 * 60_000);
  expect(w.writes()).toBe(3);
});

it("publishes what changed while it was writing", async () => {
  const w = await openWorkspace();
  w.publishWith(async (...input) => {
    w.publishWith(undefined);
    await w.send("ada", "comments.markUpdatesRead", {
      subjects: [{ kind: "task", id: "task" }],
      through: 100,
    });
    await w.publishAsNow(...input);
  });
  await w.send("bea", "comments.post", {
    id: "a",
    subject: { kind: "task", id: "task" },
    body: NAMES_ADA,
  });
  await w.ring();
  expect(w.published.get("ada")).toMatchObject({ commentId: "a" });
  await w.ring();
  expect(w.published.get("ada")).toBeNull();
});

it("publishes nothing about a person who left, and everything again when a Workspace is restored", async () => {
  const w = await openWorkspace();
  await w.send("bea", "comments.post", {
    id: "a",
    subject: { kind: "task", id: "task" },
    body: NAMES_ADA,
  });
  await w.ring();
  w.published.clear();
  await w.roster(2_000);
  await w.ring();
  await w.roster();
  await w.ring();
  expect(w.published.get("ada")).toMatchObject({ commentId: "a" });
  await w.roster(null, ["bea"]);
  await w.ring();
  expect(w.published.get("ada")).toBeNull();
});

it("waits ten seconds from the first mention, checks the latest, and retries only while unread", async () => {
  const w = await openWorkspace();
  const subject = { kind: "task", id: "task" };
  await w.send("bea", "comments.post", { id: "first", subject, body: NAMES_ADA });
  await w.ring();
  await w.send("bea", "comments.post", { id: "latest", subject, body: NAMES_ADA + " Check this" });
  await w.ring(8_999);
  expect(w.alerts).toEqual([]);
  w.outage(true);
  await w.ring(1);
  w.outage(false);
  await w.ring(29_999);
  expect(w.alerts).toEqual([]);
  await w.ring(1);
  expect(w.alerts).toMatchObject([
    { accountId: "ada", commentId: "latest", text: "@Ada Check this" },
  ]);
  await w.send("ada", "comments.post", { id: "agent", subject, via: "Codex", body: NAMES_ADA });
  w.outage(true);
  await w.ring(10_000);
  await w.send("ada", "comments.markUpdatesRead", { subjects: [subject], through: 100 });
  w.outage(false);
  await w.ring(30_000);
  expect(w.alerts).toMatchObject([{ commentId: "latest" }, { state: "handled" }]);
});

it("does not repeat the accepted mention when a newer one is removed during delivery", async () => {
  const w = await openWorkspace();
  const subject = { kind: "task", id: "task" };
  await w.send("bea", "comments.post", { id: "first", subject, body: NAMES_ADA });
  w.duringSend(async () => {
    await w.send("bea", "comments.post", { id: "second", subject, body: NAMES_ADA });
    await w.send("bea", "comments.edit", { id: "second", body: "Never mind" });
  });
  await w.ring(10_000);
  await w.ring(10_000);
  expect(w.alerts).toMatchObject([{ commentId: "first" }]);
});

it("returns the caller's read boundary and leaves later comments unread", async () => {
  const w = await openWorkspace();
  const subject = { kind: "task", id: "task" };
  const read = (accountId: string) =>
    w.kernel.query({
      accountId,
      type: "tasks.getContext",
      payload: { taskId: "task" },
    });
  await w.send("bea", "comments.post", { id: "first", subject, body: NAMES_ADA });
  const shown = taskContextSchema.parse(await read("ada"));
  expect(shown).toMatchObject({ unread: { firstCommentId: "first", through: expect.any(Number) } });
  expect(await read("bea")).toMatchObject({ unread: null });
  await w.send("bea", "comments.post", { id: "later", subject, body: NAMES_ADA });
  await w.send("ada", "comments.markUpdatesRead", {
    subjects: [subject],
    through: shown.unread?.through,
  });
  expect(await read("ada")).toMatchObject({ unread: { firstCommentId: "later" } });
});

it("marks a later assignment and a shown mention while the earlier comment stays unread", async () => {
  const w = await openWorkspace();
  const subject = { kind: "task", id: "task" };
  const read = async () =>
    taskContextSchema.parse(
      await w.kernel.query({
        accountId: "ada",
        type: "tasks.getContext",
        payload: { taskId: "task" },
      }),
    ).unread;
  await w.send("bea", "comments.post", { id: "first", subject, body: NAMES_ADA });
  await w.send("bea", "tasks.update", {
    id: "task",
    assignee: { kind: "member", accountId: "ada" },
  });
  await w.send("bea", "comments.post", { id: "later", subject, body: NAMES_ADA });
  const shown = await read();
  await w.send("ada", "comments.markUpdatesRead", {
    subjects: [subject],
    through: shown?.through,
    heading: true,
    commentIds: ["later"],
  });
  expect(await read()).toEqual({
    firstCommentId: "first",
    comments: [expect.objectContaining({ id: "first" })],
    through: shown?.comments[0]?.through,
  });
});

it("alerts only newly named people, even after unfollowing, including for their own agent", async () => {
  const w = await openWorkspace();
  const subject = { kind: "task", id: "task" };
  await w.send("ada", "comments.setFollowing", { subject, following: false });
  await w.send("ada", "comments.post", { id: "self", subject, body: NAMES_ADA });
  await w.send("bea", "comments.post", { id: "plain", subject, body: "Hi" });
  await w.send("bea", "tasks.update", { id: "task", statusId: "status_in_progress" });
  await w.ring(10_000);
  expect(w.alerts).toEqual([]);
  await w.send("bea", "comments.edit", { id: "plain", body: NAMES_ADA });
  await w.ring(10_000);
  await w.send("bea", "comments.edit", { id: "plain", body: NAMES_ADA + "!" });
  await w.ring(10_000);
  await w.send("ada", "comments.post", { id: "agent", subject, body: NAMES_ADA, via: "Codex" });
  await w.ring(10_000);
  expect(w.alerts).toMatchObject([
    { commentId: "plain", accountId: "ada" },
    { commentId: "agent", accountId: "ada", author: "Ada via Codex" },
  ]);
});

it("skips a mention after the person leaves and ends delivery attempts after 24 hours", async () => {
  const w = await openWorkspace();
  const subject = { kind: "task", id: "task" };
  await w.send("bea", "comments.post", { id: "first", subject, body: NAMES_ADA });
  await w.roster(null, ["bea"]);
  await w.ring(10_000);
  expect(w.alerts).toEqual([]);
  await w.roster();
  await w.send("bea", "comments.post", { id: "next", subject, body: NAMES_ADA });
  w.outage(true);
  await w.ring(10_000);
  w.outage(false);
  await w.ring(24 * 60 * 60 * 1000);
  expect(w.alerts).toEqual([]);
});

it("withdraws a delivered mention once, except on the phone that read it, and never rings again on Undo", async () => {
  const w = await openWorkspace();
  const subject = { kind: "task", id: "task" };
  const deviceId = crypto.randomUUID();
  await w.send("bea", "comments.post", { id: "first", subject, body: NAMES_ADA });
  await w.ring(10_000);
  const operationId = crypto.randomUUID();
  await w.kernel.executeMutation({
    accountId: "ada",
    mutationId: operationId,
    type: "comments.markUpdatesRead",
    payload: { subjects: [subject], through: 100, deviceId },
  });
  await w.ring();
  await w.send("ada", "comments.undoMarkUpdatesRead", { operationId });
  await w.ring(10_000);
  expect(w.alerts).toMatchObject([
    { commentId: "first" },
    { state: "handled", taskId: "task", deviceId },
  ]);
});

it("withdraws when a Task is deleted and never rings on restoration", async () => {
  const w = await openWorkspace();
  const subject = { kind: "task", id: "task" };
  await w.send("bea", "comments.post", { id: "first", subject, body: NAMES_ADA });
  await w.ring(10_000);
  await w.send("bea", "tasks.delete", { id: "task" });
  await w.ring();
  await w.send("bea", "tasks.restore", { id: "task" });
  await w.ring(10_000);
  expect(w.alerts).toMatchObject([{ commentId: "first" }, { state: "handled" }]);
});

it("does not replay an accepted mention across a Service restart", async () => {
  const w = await openWorkspace();
  const subject = { kind: "task", id: "task" };
  await w.send("bea", "comments.post", { id: "first", subject, body: NAMES_ADA });
  await w.ring(10_000);
  w.restart();
  await w.send("bea", "tasks.update", { id: "task", title: "Pay suppliers" });
  await w.ring(24 * 60 * 60 * 1000);
  expect(w.alerts).toMatchObject([{ commentId: "first" }]);
});

it("cancels an unread alert for a deleted Workspace and does not revive it on restoration", async () => {
  const w = await openWorkspace();
  const subject = { kind: "task", id: "task" };
  await w.send("bea", "comments.post", { id: "first", subject, body: NAMES_ADA });
  await w.roster(5_000);
  await w.roster();
  await w.ring(10_000);
  expect(w.alerts).toEqual([]);
});

it("alerts only the final assignee after ten seconds and withdraws on reassignment", async () => {
  const w = await openWorkspace();
  const assign = (actor: string, accountId: string) =>
    w.send(actor, "tasks.update", { id: "task", assignee: { kind: "member", accountId } });
  await assign("bea", "ada");
  await w.ring(8_999);
  await assign("ada", "bea");
  await w.ring(9_999);
  expect(w.alerts).toEqual([]);
  await w.ring(1);
  expect(w.alerts).toMatchObject([
    {
      accountId: "bea",
      taskId: "task",
      commentId: null,
      reason: "assignment",
      state: "blocked",
      title: "Ada gave you PAY-1",
      text: "Pay task",
    },
  ]);
  await assign("ada", "ada");
  await w.ring(10_000);
  expect(w.alerts).toMatchObject([
    { state: "blocked" },
    { state: "handled", accountId: "bea", taskId: "task" },
  ]);
  expect(w.published.get("bea")).toBeNull();
});

it("rings once for twelve due assignments, separately for mentions, and withdraws the bundle when the last one is read", async () => {
  const w = await openWorkspace();
  const tasks = Array.from({ length: 12 }, (_, n) => ({
    id: "invoice-" + n,
    title: "Invoice " + n,
    assignee: { kind: "member", accountId: "ada" },
  }));
  await w.send("bea", "tasks.createMany", { tasks });
  for (const id of ["task", "other"])
    await w.send("bea", "comments.post", {
      id: "comment-" + id,
      subject: { kind: "task", id },
      body: NAMES_ADA,
    });
  await w.ring(10_000);
  expect(w.alerts).toHaveLength(3);
  expect(w.alerts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        accountId: "ada",
        taskId: null,
        commentId: null,
        reason: "assignment",
        title: "Bea gave you 12 Tasks",
      }),
      expect.objectContaining({ taskId: "task", commentId: "comment-task" }),
      expect.objectContaining({ taskId: "other", commentId: "comment-other" }),
    ]),
  );
  const read = (items: typeof tasks) =>
    w.send("ada", "comments.markUpdatesRead", {
      subjects: items.map(({ id }) => ({ kind: "task", id })),
      through: 100,
    });
  await read(tasks.slice(0, 11));
  await w.ring();
  expect(w.alerts).toHaveLength(3);
  await read(tasks.slice(11));
  await w.ring();
  expect(w.alerts).toHaveLength(4);
  expect(w.alerts.at(-1)).toMatchObject({ state: "handled", taskId: null, reason: "assignment" });
});

it("withdraws both the shared assignment and the later mention on the last waiting Task", async () => {
  const w = await openWorkspace();
  const subjects = ["first", "second"].map((id) => ({ kind: "task", id }));
  const tasks = subjects.map(({ id }) => ({
    id,
    title: id,
    assignee: { kind: "member", accountId: "ada" },
  }));
  await w.send("bea", "tasks.createMany", { tasks });
  await w.ring(10_000);
  const bundle = w.alerts[0];
  expect(bundle).toMatchObject({ state: "blocked", taskId: null, reason: "assignment" });
  await w.send("ada", "comments.markUpdatesRead", { subjects: subjects.slice(0, 1), through: 100 });
  await w.ring();
  await w.send("bea", "comments.post", { id: "mention", subject: subjects[1], body: NAMES_ADA });
  await w.ring(10_000);
  expect(w.alerts).toHaveLength(2);
  await w.send("ada", "comments.markUpdatesRead", { subjects: subjects.slice(1), through: 100 });
  await w.ring();
  expect(w.alerts.slice(2)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ state: "handled", taskId: "second", commentId: "mention" }),
      expect.objectContaining({
        state: "handled",
        taskId: null,
        reason: "assignment",
        through: bundle?.through,
      }),
    ]),
  );
});

it("does not alert for a person's own handover or their agent taking work", async () => {
  const w = await openWorkspace();
  await w.send("ada", "tasks.update", {
    id: "other",
    assignee: { kind: "member", accountId: "ada" },
  });
  await w.send("ada", "tasks.startWork", {
    taskId: "task",
    environmentId: "mac",
    agentName: "Codex",
    startedAt: 100,
  });
  await w.ring(10_000);
  expect(w.alerts).toEqual([]);
  expect(w.published.get("ada")).toBeUndefined();
});

it("keeps the same delivery identity when one Task is read during a bundle retry", async () => {
  const w = await openWorkspace();
  await w.send("bea", "tasks.updateMany", {
    ids: ["task", "other"],
    patch: { assignee: { kind: "member", accountId: "ada" } },
  });
  w.duringSend(() => Promise.reject(new Error("One phone failed")));
  await w.ring(10_000);
  expect(w.alerts).toMatchObject([{ taskId: null }]);
  await w.send("ada", "comments.markUpdatesRead", {
    subjects: [{ kind: "task", id: "other" }],
    through: 100,
  });
  w.duringSend(() => Promise.resolve());
  await w.ring();
  await w.ring(29_000);
  expect(w.alerts).toHaveLength(2);
  expect(w.alerts[1]).toMatchObject({
    taskId: null,
    state: "blocked",
    through: w.alerts[0]?.through,
  });
});

it("a result rings once for its reviewer and stays until they decide", async () => {
  const at = await openWorkspace();
  const deliver = async (workId: string) => {
    await at.kernel.executeMutation({
      accountId: "ada",
      mutationId: workId,
      type: "tasks.startWork",
      payload: { taskId: "task", environmentId: "mac", agentName: "Codex", startedAt: 1 },
    });
    await at.send("ada", "tasks.deliver", {
      taskId: "task",
      environmentId: "mac",
      workId,
      summary: "Done",
      findings: [],
      checks: [],
      pullRequest: null,
      files: [],
      source: { kind: "not_recorded" },
    });
  };
  await deliver("one");
  await at.ring(10_000);
  expect(at.alerts).toMatchObject([
    { accountId: "ada", state: "blocked", reason: "review", title: "Codex delivered PAY-1" },
  ]);
  expect(at.published.get("ada")).toMatchObject({ reason: "review", via: "Codex" });
  const decide = (revision: number, decision: object) =>
    at.send("ada", "tasks.decideDelivery", { taskId: "task", revision, ...decision });
  await decide(1, { decision: "changes_requested", feedback: "Again" });
  await at.ring(10_000);
  expect(at.alerts.at(-1)).toMatchObject({ state: "handled", reason: "review" });
  expect(at.published.get("ada")).toBeNull();
  // The next revision is another thing to decide.
  await deliver("two");
  await at.ring(10_000);
  expect(at.alerts.at(-1)).toMatchObject({ state: "blocked", reason: "review" });
  expect(at.alerts).toHaveLength(3);
});
