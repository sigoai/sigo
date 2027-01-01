import type { WorkspaceMutationRejection, WorkspaceSyncSession } from "@sigo/workspaces/client";
import { afterEach, expect, it } from "vitest";

import { giveBackRefusedComments, refusedTaskComment } from "./refused-task-comments.ts";
import { clearAllTaskCommentDrafts, taskCommentDrafts } from "./task-comment-drafts.ts";
import { createSeededSession, makeComment, makeTask } from "./task-list-test-fixture.tsx";

const serviceOrigin = "https://api.example";
const drafts = taskCommentDrafts({ serviceOrigin, workspaceId: "ws-pay", accountId: "leen" });

const open: WorkspaceSyncSession[] = [];
afterEach(() => {
  for (const session of open.splice(0)) session.close();
  clearAllTaskCommentDrafts(serviceOrigin);
});

function refusal(
  mutationId: string,
  payload: unknown,
  rest: Partial<WorkspaceMutationRejection> = {},
): WorkspaceMutationRejection {
  const type = "comments.post";
  return { mutationId, type, payload, code: "INVALID_MUTATION", reason: "No", ...rest };
}

const DELETED = {
  code: "CONFLICT" as const,
  data: {
    reason: "task_deleted",
    taskId: "t-1",
    identifier: "PAY-1",
    deletedBy: "mei",
    deletedByName: "Mei",
    deletedAt: 1,
  },
};

/** A tab on the outbox `kept`, which every tab of the device shares. */
async function openTab(kept: Map<string, WorkspaceMutationRejection>) {
  const { session } = await createSeededSession({
    tasks: [makeTask({ id: "t-1", title: "Fix Safari pay click" })],
    comments: [makeComment({ id: "c-1", body: "Only Safari 17" })],
  });
  await session.localReady;
  open.push(session);
  return {
    ...session,
    listArchivedMutations: async () => [...kept.values()],
    discardArchivedMutation: async (id: string) => void kept.delete(id),
  };
}

const keptIn = (...rejections: WorkspaceMutationRejection[]) =>
  new Map(rejections.map((rejection) => [rejection.mutationId, rejection]));
const texts = () =>
  Object.fromEntries(Object.entries(drafts.getState()).map(([target, { text }]) => [target, text]));

it("moves every refused text to the field it came from and lets the outbox forget it", async () => {
  const kept = keptIn(
    refusal("m-1", { id: "a", subject: { kind: "task", id: "t-1" }, body: "On the Task" }),
    refusal("m-2", { id: "b", threadId: "c-1", body: "A reply" }),
    refusal("m-3", { id: "c", subject: { kind: "task", id: "t-1" }, body: "Again on the Task" }),
    refusal("m-4", { title: "Not a comment" }, { type: "tasks.create" }),
  );
  await giveBackRefusedComments(await openTab(kept), drafts);
  expect(texts()).toEqual({
    "task:t-1": "On the Task\n\nAgain on the Task",
    "thread:c-1": "A reply",
  });
  expect(drafts.getState()["thread:c-1"]?.taskId).toBe("t-1");
  expect([...kept.keys()]).toEqual(["m-4"]);
});

it("gives a text back once when two tabs hear of the refusal", async () => {
  const kept = keptIn(
    refusal("m-1", { id: "a", subject: { kind: "task", id: "t-1" }, body: "Once" }),
  );
  const tabs = await Promise.all([openTab(kept), openTab(kept)]);
  await Promise.all(tabs.map((tab) => giveBackRefusedComments(tab, drafts)));
  expect(texts()).toEqual({ "task:t-1": "Once" });
});

it("writes nothing for a person who has just signed out", async () => {
  const kept = keptIn(
    refusal("m-1", { id: "a", subject: { kind: "task", id: "t-1" }, body: "Private" }),
  );
  const tab = await openTab(kept);
  const move = giveBackRefusedComments(tab, drafts);
  tab.close();
  await move;
  expect(texts()).toEqual({});
});

it("knows the Task of a reply that was refused because the Task is deleted", () => {
  const reply = refusal("m-1", { id: "b", threadId: "gone", body: "A reply" }, DELETED);
  expect(refusedTaskComment(reply)).toMatchObject({
    target: "thread:gone",
    subject: { kind: "task", id: "t-1" },
    problem: "Not posted. The Task was deleted. Your text is still here.",
  });
});

it("gives a refused edit back to the comment, and names the Task when the comment is gone", async () => {
  const edit = (mutationId: string, id: string, rest = {}) =>
    refusal(mutationId, { id, body: `Edit of ${id}` }, { type: "comments.edit", ...rest });
  const data = { reason: "comment_deleted", subject: { kind: "task", id: "t-1" } };
  const kept = keptIn(edit("m-1", "c-1"), edit("m-2", "gone", { code: "CONFLICT", data }));
  await giveBackRefusedComments(await openTab(kept), drafts);
  expect(kept.size).toBe(0);
  const all = drafts.getState();
  expect(all["comment:c-1"]).toMatchObject({
    taskId: "t-1",
    text: "Edit of c-1",
    returned: { problem: "Not saved. Sigo could not save it. Your text is still here." },
  });
  expect(all["comment:gone"]).toMatchObject({
    taskId: "t-1",
    returned: { problem: "Not saved. The comment was deleted. Your text is still here." },
  });
});

it("leaves a text in the outbox when nobody can say which Task it belongs to", async () => {
  const kept = keptIn(
    refusal("m-1", { id: "a", threadId: "gone", body: "A reply" }, { code: "NOT_FOUND" }),
  );
  const told = await giveBackRefusedComments(await openTab(kept), drafts);
  expect(told.map(({ mutationId }) => mutationId)).toEqual(["m-1"]);
  expect(texts()).toEqual({});
  expect([...kept.keys()]).toEqual(["m-1"]);
});

it("returns an offline reply to the deleted Document even before its thread loads", async () => {
  const kept = keptIn(
    refusal(
      "late",
      { id: "reply", threadId: "missing", body: "Offline note" },
      {
        code: "CONFLICT",
        data: { reason: "document_deleted", documentId: "0194731b-23b1-747d-b017-daf1bd95a653" },
      },
    ),
  );
  expect(refusedTaskComment(kept.get("late")!)).toMatchObject({
    subject: { kind: "document", id: "0194731b-23b1-747d-b017-daf1bd95a653" },
  });
  await giveBackRefusedComments(await openTab(kept), drafts);
  expect(drafts.getState()["thread:missing"]).toMatchObject({
    taskId: "0194731b-23b1-747d-b017-daf1bd95a653",
    text: "Offline note",
    returned: { problem: expect.stringContaining("Document was deleted") },
  });
  expect(kept.size).toBe(0);
});

it("gives a refused request for changes back to its field and keeps nothing of a refused Accept", async () => {
  const decide = (mutationId: string, payload: object) =>
    refusal(
      mutationId,
      { taskId: "t-1", revision: 2, ...payload },
      {
        type: "tasks.decideDelivery",
        code: "CONFLICT",
        reason: "r3 came in after r2. Look at it first.",
      },
    );
  const kept = keptIn(
    decide("m-1", { decision: "changes_requested", feedback: "Keep the word Pay" }),
    decide("m-2", { decision: "accepted" }),
  );
  await giveBackRefusedComments(await openTab(kept), drafts);
  expect(kept.size).toBe(0);
  expect(drafts.getState()).toMatchObject({
    "review:t-1": {
      taskId: "t-1",
      text: "Keep the word Pay",
      returned: { problem: "Not sent. r3 came in after r2. Look at it first." },
    },
  });
});
