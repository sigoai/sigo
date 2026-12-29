import {
  createDiscussion,
  deleteCommentOptimistically,
  editCommentOptimistically,
  postCommentOptimistically,
  restoreCommentOptimistically,
  setCommentReactionOptimistically,
  setCommentThreadResolutionOptimistically,
  commentsCollectionDescriptor,
  withDiscussion,
  type DiscussionState,
} from "@sigo/comments/client";
import type { CommentRow, CommentReaction } from "@sigo/comments/contract";
import {
  openWorkspaceSyncSession,
  type OpenWorkspaceSyncSessionOptions,
  type WorkspaceSyncSession,
} from "@sigo/workspaces/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { TASK_SYNC_COLLECTIONS, discussionOfLinkedTask } from "./client.ts";

type Outbox = NonNullable<OpenWorkspaceSyncSessionOptions["outbox"]>;

function comment(id: string, threadId: string, createdAt: number): CommentRow {
  return {
    id,
    subject: { kind: "task", id: threadId === "elsewhere" ? "other" : "task" },
    threadId,
    body: `Text of ${id}`,
    authorId: "ada",
    authorName: "Ada",
    via: null,
    createdAt,
    editedAt: null,
    deletedAt: null,
  };
}

function reaction(commentId: string, accountId: string, createdAt: number): CommentReaction {
  return {
    id: `👍:${accountId}:${commentId}`,
    subject: { kind: "task", id: commentId === "elsewhere" ? "other" : "task" },
    commentId,
    emoji: "👍",
    accountId,
    accountName: null,
    createdAt,
  };
}

const NEVER: Outbox["enqueue"] = () => new Promise(() => undefined);

async function openSession(enqueue = NEVER) {
  const session = openWorkspaceSyncSession({
    workspaceId: "payments",
    serviceOrigin: "https://api.sigo.sh",
    getToken: () => "token",
    collections: TASK_SYNC_COLLECTIONS,
    indexedDB: null,
    broadcastChannel: null,
    autoReconnect: false,
    connectWebSocket: () => new Promise(() => undefined),
    storage: {
      loadInitialState: async () => ({
        seq: 5,
        workspaceKey: "PAY",
        role: "guest",
        collections: {
          comment_threads: [
            { id: "second", subject: { kind: "task" as const, id: "task" }, resolution: null },
            { id: "first", subject: { kind: "task" as const, id: "task" }, resolution: null },
            { id: "elsewhere", subject: { kind: "task" as const, id: "other" }, resolution: null },
          ],
          comments: [
            comment("answer", "first", 30),
            comment("second", "second", 20),
            comment("elsewhere", "elsewhere", 5),
            comment("first", "first", 10),
          ],
          comment_reactions: [
            reaction("answer", "gus", 40),
            reaction("answer", "ada", 35),
            reaction("elsewhere", "ada", 6),
          ],
        },
      }),
      saveSnapshot: async () => undefined,
      saveDelta: async () => undefined,
      clear: async () => undefined,
    },
    outbox: { enqueue, pendingCount: () => 0 },
  });
  onTestFinished(() => session.close());
  await session.localReady;
  // The Task is on the screen.
  const discussion = createDiscussion(session, "task");
  onTestFinished(discussion.subscribe(() => undefined));
  await expect.poll(() => discussion.getState().known).toBe(true);
  return session;
}

const threadsOf = (session: WorkspaceSyncSession) =>
  createDiscussion(session, "task").getState().threads;

const ids = ({ threads }: DiscussionState) =>
  threads.map(({ comments }) => comments.map(({ id }) => id));

it("reads the threads of one Task, and draws again only what changed", async () => {
  const session = await openSession();
  const discussion = createDiscussion(session, "task");
  onTestFinished(discussion.subscribe(vi.fn()));
  const before = discussion.getState();
  expect(ids(before)).toEqual([["first", "answer"], ["second"]]);

  const comments = session.getPartition("task").getCollection(commentsCollectionDescriptor);
  comments.applyOptimisticUpsert("m-1", comment("elsewhere-2", "elsewhere", 40));
  expect(discussion.getState()).toBe(before);

  comments.applyOptimisticUpsert("m-2", comment("more", "second", 50));
  const after = discussion.getState();
  expect(ids(after)).toEqual([
    ["first", "answer"],
    ["second", "more"],
  ]);
  expect(after.threads[0]).toBe(before.threads[0]);
});

it("names the comments that belong to a page from the address of its Task", () => {
  const stored = {
    tasks: [
      { id: "id-1", identifier: "PAY-1" },
      { id: "id-2", identifier: "PAY-2" },
    ],
  };
  expect(discussionOfLinkedTask(stored, "pay-2")).toBe("id-2");
  expect(discussionOfLinkedTask(stored, "id-1")).toBe("id-1");
  expect(discussionOfLinkedTask(stored, "PAY-3")).toBeUndefined();
  expect(discussionOfLinkedTask({}, "PAY-1")).toBeUndefined();
});

it("shows a new thread and a reply at once, last, and as not sent yet", async () => {
  const enqueue = vi.fn<Outbox["enqueue"]>(NEVER);
  const session = await openSession(enqueue);
  // The clock of this device runs behind the comments that are there.
  vi.useFakeTimers({ now: 15, toFake: ["Date"] });
  onTestFinished(() => void vi.useRealTimers());

  const author = {
    subject: { kind: "task" as const, id: "task" },
    authorId: "gus",
    authorName: "Gus",
  };
  const reply = postCommentOptimistically(session, {
    ...author,
    threadId: "first",
    body: "Me too",
  });
  const opening = postCommentOptimistically(session, { ...author, body: "Another thing" });

  const threads = threadsOf(session);
  expect(ids({ threads, known: true })).toEqual([
    ["first", "answer", reply.id],
    ["second"],
    [opening.id],
  ]);
  expect(threads.map(({ unsentIds }) => unsentIds)).toEqual([[reply.id], [], [opening.id]]);
  expect(threads[2]?.comments[0]).toMatchObject({
    body: "Another thing",
    authorId: "gus",
    authorName: "Gus",
    via: null,
  });
  expect(enqueue.mock.calls.map(([{ type, payload }]) => ({ type, payload }))).toEqual([
    { type: "comments.post", payload: { id: reply.id, threadId: "first", body: "Me too" } },
    {
      type: "comments.post",
      payload: {
        id: opening.id,
        subject: { kind: "task" as const, id: "task" },
        body: "Another thing",
      },
    },
  ]);
});

it("takes the Service's comment in the place of its own, once", async () => {
  const session = await openSession(async ({ mutationId, payload }) => {
    const { id, body } = payload as { id: string; body: string };
    const posted = { ...comment(id, id, 900), body, authorId: "gus", authorName: "Gus B" };
    const change = { seq: 6, op: "upsert" as const, actorAccountId: "gus", createdAt: 900 };
    const thread = { id, subject: { kind: "task" as const, id: "task" }, resolution: null };
    return {
      mutationId,
      seq: 6,
      deduplicated: false,
      changes: [
        { ...change, collection: "comment_threads", entityId: id, payload: thread },
        { ...change, collection: "comments", entityId: id, payload: posted },
      ],
      result: { comment: posted },
    };
  });
  const { id, confirmed } = postCommentOptimistically(session, {
    subject: { kind: "task" as const, id: "task" },
    body: "Hello",
    authorId: "gus",
    authorName: null,
  });
  await expect(confirmed).resolves.toMatchObject({ id, authorName: "Gus B" });
  const last = threadsOf(session).at(-1);
  expect(last).toMatchObject({ id, unsentIds: [], comments: [{ id, createdAt: 900 }] });
  expect(threadsOf(session)).toHaveLength(3);
});

it("shows an edit at once, with the time of it", async () => {
  const session = await openSession();
  editCommentOptimistically(session, { id: "answer", body: "Better" });
  const [first] = threadsOf(session);
  expect(first?.comments[1]).toMatchObject({ body: "Better", editedAt: expect.any(Number) });
});

it("takes deleted comments away at once and brings them back where they were", async () => {
  const enqueue = vi.fn<Outbox["enqueue"]>(NEVER);
  const session = await openSession(enqueue);
  const discussion = createDiscussion(session, "task");
  const threads = () =>
    discussion
      .getState()
      .threads.map(({ comments }) => comments.map(({ id, body }) => body ?? `(${id})`));
  const remove = (id: string) => {
    const thread = discussion
      .getState()
      .threads.find(({ comments }) => comments.some((c) => c.id === id));
    const said = thread?.comments.find((c) => c.id === id);
    if (!thread || !said) throw new Error(`${id} is not there.`);
    deleteCommentOptimistically(session, thread, id);
    return () => restoreCommentOptimistically(session, thread, said);
  };
  const all = discussion.getState().threads;

  const restoreFirst = remove("first");
  expect(threads()).toEqual([["(first)", "Text of answer"], ["Text of second"]]);
  const restoreAnswer = remove("answer");
  expect(threads()).toEqual([["Text of second"]]);
  const restoreSecond = remove("second");
  expect(threads()).toEqual([]);

  restoreSecond();
  restoreAnswer();
  expect(threads()).toEqual([["(first)", "Text of answer"], ["Text of second"]]);
  restoreFirst();
  expect(discussion.getState().threads.map(({ comments }) => comments)).toEqual(
    all.map(({ comments }) => comments),
  );
  expect(enqueue.mock.calls.map(([{ type, payload }]) => ({ type, payload }))).toEqual([
    ...["first", "answer", "second"].map((id) => ({
      type: "comments.delete",
      payload: { id },
    })),
    ...["second", "answer", "first"].map((id) => ({
      type: "comments.restore",
      payload: { id },
    })),
  ]);
});

it("brings a reply back into a thread whose first comment was deleted after it", async () => {
  const session = await openSession();
  const discussion = createDiscussion(session, "task");
  const [before] = discussion.getState().threads;
  const answer = before?.comments[1];
  if (!before || !answer) throw new Error("The thread is missing.");
  deleteCommentOptimistically(session, before, "answer");
  const [left] = discussion.getState().threads;
  if (!left) throw new Error("The thread is missing.");
  deleteCommentOptimistically(session, left, "first");
  restoreCommentOptimistically(session, before, answer);
  expect(discussion.getState().threads[0]?.comments).toMatchObject([
    { id: "first", body: null },
    { id: "answer", body: "Text of answer" },
  ]);
});

it("takes the conclusion from its thread at once when it is deleted", async () => {
  const session = await openSession();
  const thread = () => threadsOf(session)[0];
  const settle = { threadId: "first", resolution: { conclusionId: "answer" } };
  const actor = { actorId: "gus", actorName: "Gus" };
  setCommentThreadResolutionOptimistically(session, { ...settle, ...actor });
  const before = thread();
  const answer = before?.comments[1];
  if (!before || !answer) throw new Error("The thread is missing.");
  deleteCommentOptimistically(session, before, "answer");
  expect(thread()?.resolution).toMatchObject({ resolvedBy: "gus", conclusionId: null });
});

const resolutionOf = (session: Awaited<ReturnType<typeof openSession>>, id: string) =>
  threadsOf(session).find((thread) => thread.id === id)?.resolution;

it("resolves a thread at once, and a reply opens it again, before the Service knows", async () => {
  const enqueue = vi.fn<Outbox["enqueue"]>(NEVER);
  const session = await openSession(enqueue);
  vi.useFakeTimers({ now: 900, toFake: ["Date"] });
  onTestFinished(() => void vi.useRealTimers());

  const actor = { actorId: "gus", actorName: "Gus" };
  setCommentThreadResolutionOptimistically(session, {
    threadId: "first",
    resolution: { conclusionId: "answer" },
    ...actor,
  });
  expect(resolutionOf(session, "first")).toEqual({
    resolvedBy: "gus",
    resolvedByName: "Gus",
    resolvedAt: 900,
    conclusionId: "answer",
  });
  expect(resolutionOf(session, "second")).toBeNull();

  postCommentOptimistically(session, {
    subject: { kind: "task" as const, id: "task" },
    threadId: "first",
    body: "But why?",
    authorId: "gus",
    authorName: "Gus",
  });
  expect(resolutionOf(session, "first")).toBeNull();

  setCommentThreadResolutionOptimistically(session, {
    threadId: "first",
    resolution: { conclusionId: null },
    ...actor,
  });
  expect(resolutionOf(session, "first")).toMatchObject({ conclusionId: null });
  setCommentThreadResolutionOptimistically(session, {
    threadId: "first",
    resolution: null,
    ...actor,
  });
  expect(resolutionOf(session, "first")).toBeNull();
  expect(
    enqueue.mock.calls
      .map(([{ type, payload }]) => ({ type, payload }))
      .filter(({ type }) => type !== "comments.post"),
  ).toEqual(
    [{ conclusionId: "answer" }, { conclusionId: null }, null].map((resolution) => ({
      type: "comments.setThreadResolution",
      payload: { threadId: "first", resolution },
    })),
  );
});

it("shows a Task that is opened again as it was, until its comments are read", async () => {
  const session = await openSession();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  const discussion = createDiscussion(session, "other");
  const isKnown = () => vi.waitFor(() => expect(discussion.getState().known).toBe(true));
  const leave = discussion.subscribe(() => undefined);
  await isKnown();
  leave();
  vi.advanceTimersByTime(60_000);
  expect(ids(createDiscussion(session, "other").getState())).toEqual([]);

  onTestFinished(discussion.subscribe(() => undefined));
  expect(discussion.getState().known).toBe(false);
  expect(ids(discussion.getState())).toEqual([["elsewhere"]]);
  await isKnown();
  expect(ids(discussion.getState())).toEqual([["elsewhere"]]);
});

it("reads what was said about a Task that no page shows before it acts on it", async () => {
  const session = await openSession();
  const found = await new Promise<DiscussionState>((resolve) => {
    withDiscussion(session, "other", (discussion) => resolve(discussion.getState()));
  });
  expect(ids(found)).toEqual([["elsewhere"]]);
});

it("reacts to a comment and takes the reaction back at once", async () => {
  const enqueue = vi.fn<Outbox["enqueue"]>(NEVER);
  const session = await openSession(enqueue);
  const who = () =>
    threadsOf(session)[0]?.reactions.map((said) => `${said.emoji} ${said.accountId}`);
  expect(who()).toEqual(["👍 ada", "👍 gus"]);
  const untouched = threadsOf(session)[1];

  const mine = {
    subject: { kind: "task" as const, id: "task" },
    commentId: "answer",
    accountId: "bea",
    accountName: "Bea",
  };
  void setCommentReactionOptimistically(session, { ...mine, emoji: "🎉", reacted: true });
  expect(who()).toEqual(["👍 ada", "👍 gus", "🎉 bea"]);
  void setCommentReactionOptimistically(session, { ...mine, emoji: "🎉", reacted: false });
  expect(who()).toEqual(["👍 ada", "👍 gus"]);
  expect(threadsOf(session)[1]).toStrictEqual(untouched);
  expect(enqueue.mock.calls.map(([{ type, payload }]) => [type, payload])).toEqual([
    ["comments.setReaction", { commentId: "answer", emoji: "🎉", reacted: true }],
    ["comments.setReaction", { commentId: "answer", emoji: "🎉", reacted: false }],
  ]);
});

it("hides the reactions of a comment that is deleted, and shows them with it again", async () => {
  const session = await openSession();
  const before = threadsOf(session)[0];
  const answer = before?.comments[1];
  if (!before || !answer) throw new Error("The thread is missing.");
  void deleteCommentOptimistically(session, before, answer.id);
  expect(threadsOf(session)[0]?.reactions).toEqual([]);
  void restoreCommentOptimistically(session, before, answer);
  expect(threadsOf(session)[0]?.reactions).toEqual(before.reactions);
});
