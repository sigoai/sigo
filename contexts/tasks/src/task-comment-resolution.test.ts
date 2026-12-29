import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it, onTestFinished } from "vitest";

import { createTasksWorkspaceModule } from "./server.ts";

const SET_RESOLUTION = "comments.setThreadResolution";

/** A Task with one thread, `why`, that has the replies `because` and `answer`, and another, `other`. */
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
  const mutate = (accountId: string, type: string, payload: unknown) =>
    kernel.executeMutation({ accountId, type, payload, mutationId: crypto.randomUUID() });
  const post = (accountId: string, payload: Record<string, unknown>) =>
    mutate(accountId, "comments.post", { body: "Text", ...payload });

  await mutate("ada", "tasks.create", { id: "task", title: "Pay suppliers" });
  await post("ada", { id: "why", subject: { kind: "task" as const, id: "task" } });
  await post("bea", { id: "because", threadId: "why" });
  await post("bea", { id: "answer", threadId: "why" });
  await post("bea", { id: "other", subject: { kind: "task" as const, id: "task" } });
  now = 2_000;

  return {
    mutate,
    post,
    settle: (accountId: string, resolution: unknown, threadId = "why") =>
      mutate(accountId, SET_RESOLUTION, { threadId, resolution }),
    /** What a replica that starts now holds of the thread `why`. */
    resolution: async () => {
      const pulled = await kernel.pull({ accountId: "gus", sinceSeq: 0 });
      if (pulled.mode !== "snapshot") throw new Error("Expected a snapshot.");
      const threads = pulled.collections.find(({ collection }) => collection === "comment_threads");
      const thread = threads?.items.find((item) => (item as { id: string }).id === "why");
      return (thread as { resolution: unknown }).resolution;
    },
    changesSince: async (sinceSeq: number) => {
      const pulled = await kernel.pull({ accountId: "ada", sinceSeq });
      if (pulled.mode !== "delta") throw new Error("Expected a delta.");
      // What is new for whom is in `task-updates.test.ts`.
      return pulled.changes.filter(
        ({ collection }) => collection !== "comment_updates" && collection !== "withheld",
      );
    },
  };
}

const byGus = { resolvedBy: "gus", resolvedByName: "Gus", resolvedAt: 2_000 };

it("lets a Guest resolve a thread and open it again, on every replica", async () => {
  const f = await openDiscussion();
  const { seq, result } = await f.settle("gus", { conclusionId: null });
  const thread = {
    id: "why",
    subject: { kind: "task" as const, id: "task" },
    resolution: { ...byGus, conclusionId: null },
  };
  expect(result).toEqual({ thread });
  expect(await f.resolution()).toEqual(thread.resolution);
  expect(await f.changesSince(seq - 1)).toMatchObject([
    { collection: "comment_threads", op: "upsert", entityId: "why", payload: thread },
  ]);

  await f.settle("gus", null);
  expect(await f.resolution()).toBeNull();
});

it("takes one reply of the thread as its conclusion, and another one instead of it", async () => {
  const f = await openDiscussion();
  await f.settle("gus", { conclusionId: "because" });
  expect(await f.resolution()).toEqual({ ...byGus, conclusionId: "because" });
  await f.settle("bea", { conclusionId: "answer" });
  expect(await f.resolution()).toMatchObject({ resolvedBy: "bea", conclusionId: "answer" });
  await f.settle("bea", { conclusionId: null });
  expect(await f.resolution()).toMatchObject({ resolvedBy: "bea", conclusionId: null });
});

it("refuses a conclusion that is not a reply in the thread", async () => {
  const f = await openDiscussion();
  for (const conclusionId of ["other", "why", "nothing"]) {
    await expect(f.settle("ada", { conclusionId })).rejects.toMatchObject({
      code: "INVALID_MUTATION",
    });
  }
  await expect(f.settle("ada", { conclusionId: null }, "because")).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  expect(await f.resolution()).toBeNull();
});

it("keeps who resolved it first when somebody else does the same", async () => {
  const f = await openDiscussion();
  await f.settle("gus", { conclusionId: "answer" });
  const again = await f.settle("bea", { conclusionId: "answer" });
  expect(again.result).toMatchObject({ thread: { resolution: { resolvedBy: "gus" } } });
  expect(await f.resolution()).toEqual({ ...byGus, conclusionId: "answer" });
});

it("opens a resolved thread again in the transaction of a reply", async () => {
  const f = await openDiscussion();
  const { seq } = await f.settle("ada", { conclusionId: "answer" });
  await f.post("gus", { id: "but", threadId: "why" });
  expect(await f.resolution()).toBeNull();
  expect(await f.changesSince(seq)).toMatchObject([
    { entityId: "why", payload: { id: "why", resolution: null } },
    { entityId: "but", payload: { threadId: "why" } },
    { entityId: "task:task:gus" },
  ]);

  // A reply that is refused leaves the thread as it was.
  await f.settle("ada", { conclusionId: null });
  await expect(f.post("gus", { id: "but", threadId: "why" })).rejects.toMatchObject({
    code: "CONFLICT",
  });
  expect(await f.resolution()).not.toBeNull();
});

it("leaves the other threads of the Task as they are", async () => {
  const f = await openDiscussion();
  await f.settle("ada", { conclusionId: null });
  await f.post("gus", { id: "elsewhere", threadId: "other" });
  expect(await f.resolution()).toMatchObject({ resolvedBy: "ada" });
});

it("says who deleted the Task when a resolution comes too late", async () => {
  const f = await openDiscussion();
  await f.mutate("bea", "tasks.delete", { id: "task" });
  await expect(f.settle("gus", { conclusionId: null })).rejects.toMatchObject({
    code: "CONFLICT",
    message: "PAY-1 was deleted by Bea",
  });
});
