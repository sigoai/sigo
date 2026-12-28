import { expect, test } from "vitest";

import type { LocalTask, LocalTaskInboxEntry } from "../contract.ts";
import { taskAsks } from "./owner-asks.ts";
import { workOf } from "./use-bot-work.ts";

const attempt = { state: "running", origin: "dispatched", requirementsVersion: 1 } as const;

const task: LocalTask = {
  id: "t1",
  botId: "bot_1",
  title: "Fix the login page",
  description: "",
  checklist: [],
  requirementsVersion: 1,
  state: "needs_you",
  attempts: [
    { ...attempt, id: "a1", createdAt: 1, startedAt: 2, endedAt: 3 },
    { ...attempt, id: "a2", createdAt: 4, startedAt: 5 },
  ],
  revisions: [{ number: 1, attemptId: "a1", review: "open", summary: "", presentedAt: 3 }],
  openDecisions: [
    { kind: "review", revision: 1 },
    { kind: "failure", attemptId: "a1" },
    { kind: "question", requestId: "q1" },
    { kind: "guardrail", requestId: "q2" },
  ],
  keptWorktrees: [],
  agentRequests: ["q1", "q2"].map((id) => ({
    id,
    attemptId: "a2",
    kind: "question",
    state: "waits_for_owner",
    about: id === "q2" ? "Push to main" : "",
    command: "",
    files: [],
    questions:
      id === "q1"
        ? [{ text: "Which button is wrong?", several: false, options: [], ownWords: true }]
        : [],
    canApprove: true,
    answeredByBot: false,
    answer: "",
    correction: "",
    correctionWaiting: false,
    askedAt: 6,
    cut: false,
  })),
};
const entry: LocalTaskInboxEntry = {
  taskId: "t1",
  botId: "bot_1",
  title: "Fix the login page",
  waitsFor: "review",
  since: 3,
};

test("each ask says in one line what it is about", () => {
  expect(taskAsks(entry, task).map(({ text }) => text)).toEqual([
    "Review: Fix the login page",
    "Failed: Fix the login page",
    "Which button is wrong?",
    "Push to main",
  ]);
  // Before the Task was read, its title is all there is.
  expect(taskAsks({ ...entry, waitsFor: "question" }, undefined)[0]?.text).toBe(
    "Fix the login page",
  );
});

test("the work of a Bot is the Task that an agent works on now", () => {
  const older = { ...task, title: "Older", attempts: [{ ...attempt, id: "a0", createdAt: 1 }] };
  expect(workOf([older, task])).toEqual({ title: "Fix the login page", since: 5 });
  expect(workOf([{ ...task, attempts: task.attempts.slice(0, 1) }])).toBeUndefined();
});
