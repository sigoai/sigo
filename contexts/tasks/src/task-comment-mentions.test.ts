import { recordCommentMentions } from "@sigo/comments/server";
import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel, type WorkspaceContentModule } from "@sigo/workspaces/server";
import { expect, it, onTestFinished } from "vitest";

import { LIST_TASK_EVENTS_QUERY, listTaskEventsResultSchema } from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";
import { taskCommentSubjects } from "./server/task-comment-subject.ts";

// Members and Tasks that a comment names (ADR-0112, decision 0215).

const MEI = "[@Mei](sigo://member/mei)";
const LEEN = "[@Leen](sigo://member/leen)";
const REFUND = "[PAY-2](sigo://task/refund)";

const newlyNamed: (readonly string[])[] = [];

/** A module that asks what a text names that it did not name before, as notices will. */
const probe: WorkspaceContentModule = {
  name: "probe",
  mutations: {
    "probe.name": (ctx, payload) => {
      const { id, body } = payload as { id: string; body: string };
      const comment = {
        id,
        body,
        subject: { kind: "task" as const, id: "click" },
        threadId: id,
        authorId: "leen",
        authorName: null,
        via: null,
        createdAt: 0,
        editedAt: null,
        deletedAt: null,
      };
      newlyNamed.push(
        recordCommentMentions({ ...ctx, subjects: taskCommentSubjects, via: null }, comment)
          .memberIds,
      );
      return {};
    },
  },
};

async function openWorkspace() {
  const store = openNodeSqliteStore(":memory:");
  onTestFinished(() => store.close());
  let now = 1_000;
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    now: () => ++now,
    modules: [createTasksWorkspaceModule(), probe],
  });
  await kernel.applyRosterSnapshot({
    workspaceId: "payments",
    workspaceKey: "PAY",
    deletedAt: null,
    rosterVersion: 1,
    members: (["leen", "mei", "sam"] as const).map((accountId) => ({
      accountId,
      name: accountId,
      role: accountId === "leen" ? "owner" : accountId === "sam" ? "guest" : "member",
    })),
  });
  const send = (type: string, payload: object, accountId = "leen") =>
    kernel.executeMutation({ type, payload, accountId, mutationId: crypto.randomUUID() });
  await send("tasks.create", { id: "click", title: "Fix Safari pay click" });
  await send("tasks.create", { id: "refund", title: "Refund flow" });
  return {
    send,
    pull: (sinceSeq: number) => kernel.pull({ accountId: "mei", sinceSeq }),
    mentions: async (taskId: string) => {
      const answer = await kernel.query({
        accountId: "mei",
        type: LIST_TASK_EVENTS_QUERY,
        payload: { taskId },
      });
      return listTaskEventsResultSchema
        .parse(answer)
        .events.filter(({ kind }) => kind === "mentioned")
        .map(({ actorAccountId, payload }) => ({ by: actorAccountId, payload }));
    },
  };
}

const inClick = (commentId: string, threadId = commentId) => ({
  mentionedIn: {
    taskId: "click",
    identifier: "PAY-1",
    title: "Fix Safari pay click",
    threadId,
    commentId,
  },
});

it("says in a linked Task where it is mentioned, once for each comment", async () => {
  const f = await openWorkspace();
  await f.send("comments.post", {
    id: "a",
    subject: { kind: "task", id: "click" },
    body: `${REFUND} and ${REFUND}`,
  });
  await f.send("comments.post", { id: "b", threadId: "a", body: `Yes, ${REFUND}.` }, "sam");
  await f.send("comments.edit", { id: "a", body: `Only ${REFUND}` });

  expect(await f.mentions("refund")).toEqual([
    { by: "leen", payload: inClick("a") },
    { by: "sam", payload: inClick("b", "a") },
  ]);
  expect(await f.mentions("click")).toEqual([]);
});

it("does not count the Task itself, code, or a Task that is not there", async () => {
  const f = await openWorkspace();
  const body = `[PAY-1](sigo://task/click) \`${REFUND}\` [PAY-9](sigo://task/nothing)`;
  await f.send("comments.post", { id: "a", subject: { kind: "task", id: "click" }, body });

  expect(await f.mentions("click")).toEqual([]);
  expect(await f.mentions("refund")).toEqual([]);
});

it("takes the line away with the mention, the comment, or its Task, and brings it back", async () => {
  const f = await openWorkspace();
  await f.send("comments.post", { id: "a", subject: { kind: "task", id: "click" }, body: REFUND });
  const line = [{ by: "leen", payload: inClick("a") }];

  await f.send("comments.edit", { id: "a", body: "Nothing" });
  expect(await f.mentions("refund")).toEqual([]);
  await f.send("comments.edit", { id: "a", body: REFUND });
  expect(await f.mentions("refund")).toEqual(line);

  await f.send("comments.delete", { id: "a" });
  expect(await f.mentions("refund")).toEqual([]);
  await f.send("comments.restore", { id: "a" });
  expect(await f.mentions("refund")).toEqual(line);

  await f.send("tasks.delete", { id: "click" });
  expect(await f.mentions("refund")).toEqual([]);
});

it("tells the replicas of the linked Task, whose page reads its Activity again", async () => {
  const f = await openWorkspace();
  const { seq } = await f.pull(0);
  await f.send("comments.post", { id: "a", subject: { kind: "task", id: "click" }, body: REFUND });
  const news = await f.pull(seq);
  if (news.mode !== "delta") throw new Error("Expected a delta.");

  expect(news.changes.map(({ collection, entityId }) => `${collection}:${entityId}`)).toEqual([
    "comment_threads:a",
    "comments:a",
    "tasks:refund",
  ]);
});

it("tells the people that an edit names for the first time from those it named before", async () => {
  const f = await openWorkspace();
  await f.send("comments.post", {
    id: "a",
    subject: { kind: "task", id: "click" },
    body: `${MEI} look`,
  });
  const stranger = "[@Noor](sigo://member/noor)";
  for (const body of [`${MEI} and ${LEEN} ${stranger}`, "Nobody", `${MEI} ${LEEN}`])
    await f.send("probe.name", { id: "a", body });

  expect(newlyNamed).toEqual([["leen"], [], []]);
});
