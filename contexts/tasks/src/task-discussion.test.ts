import {
  openWorkspaceSyncSession,
  type OpenWorkspaceSyncSessionOptions,
} from "@sigo/workspaces/client";
import { expect, it, onTestFinished, vi } from "vitest";

import {
  TASK_SYNC_COLLECTIONS,
  createTaskDiscussion,
  discussionOfLinkedTask,
  postTaskCommentOptimistically,
  setTaskCommentThreadResolutionOptimistically,
  taskCommentThreadsCollectionDescriptor,
  taskCommentsCollectionDescriptor,
} from "./client.ts";
import type { TaskComment } from "./contract.ts";

type Outbox = NonNullable<OpenWorkspaceSyncSessionOptions["outbox"]>;

function comment(id: string, threadId: string, createdAt: number): TaskComment {
  return {
    id,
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
          task_comment_threads: [
            { id: "second", taskId: "task", resolution: null },
            { id: "first", taskId: "task", resolution: null },
            { id: "elsewhere", taskId: "other", resolution: null },
          ],
          task_comments: [
            comment("answer", "first", 30),
            comment("second", "second", 20),
            comment("elsewhere", "elsewhere", 5),
            comment("first", "first", 10),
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
  return session;
}

const ids = (threads: ReturnType<ReturnType<typeof createTaskDiscussion>["getState"]>) =>
  threads.map(({ comments }) => comments.map(({ id }) => id));

it("reads the threads of one Task, and draws again only what changed", async () => {
  const session = await openSession();
  const discussion = createTaskDiscussion(session, "task");
  onTestFinished(discussion.subscribe(vi.fn()));
  const before = discussion.getState();
  expect(ids(before)).toEqual([["first", "answer"], ["second"]]);

  const comments = session.getCollection(taskCommentsCollectionDescriptor);
  comments.applyOptimisticUpsert("m-1", comment("elsewhere-2", "elsewhere", 40));
  expect(discussion.getState()).toBe(before);

  comments.applyOptimisticUpsert("m-2", comment("more", "second", 50));
  const after = discussion.getState();
  expect(ids(after)).toEqual([
    ["first", "answer"],
    ["second", "more"],
  ]);
  expect(after[0]).toBe(before[0]);
  expect(createTaskDiscussion(session, "quiet").getState()).toEqual([]);
});

it("names the comments that belong to a page from the address of its Task", () => {
  const stored = {
    tasks: [
      { id: "id-1", identifier: "PAY-1" },
      { id: "id-2", identifier: "PAY-2" },
    ],
  };
  expect(discussionOfLinkedTask(stored, "pay-2")?.partition).toBe("id-2");
  expect(discussionOfLinkedTask(stored, "id-1")?.partition).toBe("id-1");
  expect(discussionOfLinkedTask(stored, "PAY-3")).toBeUndefined();
  expect(discussionOfLinkedTask({}, "PAY-1")).toBeUndefined();
});

it("shows a new thread and a reply at once, last, and as not sent yet", async () => {
  const enqueue = vi.fn<Outbox["enqueue"]>(NEVER);
  const session = await openSession(enqueue);
  // The clock of this device runs behind the comments that are there.
  vi.useFakeTimers({ now: 15, toFake: ["Date"] });
  onTestFinished(() => void vi.useRealTimers());

  const author = { taskId: "task", authorId: "gus", authorName: "Gus" };
  const reply = postTaskCommentOptimistically(session, {
    ...author,
    threadId: "first",
    body: "Me too",
  });
  const opening = postTaskCommentOptimistically(session, { ...author, body: "Another thing" });

  const threads = createTaskDiscussion(session, "task").getState();
  expect(ids(threads)).toEqual([["first", "answer", reply.id], ["second"], [opening.id]]);
  expect(threads.map(({ unsentIds }) => unsentIds)).toEqual([[reply.id], [], [opening.id]]);
  expect(threads[2]?.comments[0]).toMatchObject({
    body: "Another thing",
    authorId: "gus",
    authorName: "Gus",
    via: null,
  });
  expect(enqueue.mock.calls.map(([{ type, payload }]) => ({ type, payload }))).toEqual([
    { type: "tasks.postComment", payload: { id: reply.id, threadId: "first", body: "Me too" } },
    {
      type: "tasks.postComment",
      payload: { id: opening.id, taskId: "task", body: "Another thing" },
    },
  ]);
});

it("takes the Service's comment in the place of its own, once", async () => {
  const session = await openSession(async ({ mutationId, payload }) => {
    const { id, body } = payload as { id: string; body: string };
    const posted = { ...comment(id, id, 900), body, authorId: "gus", authorName: "Gus B" };
    const change = { seq: 6, op: "upsert" as const, actorAccountId: "gus", createdAt: 900 };
    const thread = { id, taskId: "task", resolution: null };
    return {
      mutationId,
      seq: 6,
      deduplicated: false,
      changes: [
        { ...change, collection: "task_comment_threads", entityId: id, payload: thread },
        { ...change, collection: "task_comments", entityId: id, payload: posted },
      ],
      result: { comment: posted },
    };
  });
  const { id, confirmed } = postTaskCommentOptimistically(session, {
    taskId: "task",
    body: "Hello",
    authorId: "gus",
    authorName: null,
  });
  await expect(confirmed).resolves.toMatchObject({ id, authorName: "Gus B" });
  const last = createTaskDiscussion(session, "task").getState().at(-1);
  expect(last).toMatchObject({ id, unsentIds: [], comments: [{ id, createdAt: 900 }] });
  expect(session.getCollection(taskCommentThreadsCollectionDescriptor).size).toBe(4);
});

const resolutionOf = (session: Awaited<ReturnType<typeof openSession>>, id: string) =>
  createTaskDiscussion(session, "task")
    .getState()
    .find((thread) => thread.id === id)?.resolution;

it("resolves a thread at once, and a reply opens it again, before the Service knows", async () => {
  const enqueue = vi.fn<Outbox["enqueue"]>(NEVER);
  const session = await openSession(enqueue);
  vi.useFakeTimers({ now: 900, toFake: ["Date"] });
  onTestFinished(() => void vi.useRealTimers());

  const actor = { actorId: "gus", actorName: "Gus" };
  setTaskCommentThreadResolutionOptimistically(session, {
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

  postTaskCommentOptimistically(session, {
    taskId: "task",
    threadId: "first",
    body: "But why?",
    authorId: "gus",
    authorName: "Gus",
  });
  expect(resolutionOf(session, "first")).toBeNull();

  setTaskCommentThreadResolutionOptimistically(session, {
    threadId: "first",
    resolution: { conclusionId: null },
    ...actor,
  });
  expect(resolutionOf(session, "first")).toMatchObject({ conclusionId: null });
  setTaskCommentThreadResolutionOptimistically(session, {
    threadId: "first",
    resolution: null,
    ...actor,
  });
  expect(resolutionOf(session, "first")).toBeNull();
  expect(
    enqueue.mock.calls
      .map(([{ type, payload }]) => ({ type, payload }))
      .filter(({ type }) => type !== "tasks.postComment"),
  ).toEqual(
    [{ conclusionId: "answer" }, { conclusionId: null }, null].map((resolution) => ({
      type: "tasks.setCommentThreadResolution",
      payload: { threadId: "first", resolution },
    })),
  );
});
