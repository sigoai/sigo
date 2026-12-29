import type { PublishMentionSummaries } from "@sigo/comments/server";
import { openNodeSqliteStore } from "@sigo/sqlite-store";
import type { WaitingMention } from "@sigo/workspaces/contract";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it, onTestFinished } from "vitest";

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
    for (const { accountId, mention } of summaries) published.set(accountId, mention);
    return Promise.resolve();
  };
  const publishAsNow = publish;
  let writes = 0;
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    now: () => now,
    modules: [
      createTasksWorkspaceModule({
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
