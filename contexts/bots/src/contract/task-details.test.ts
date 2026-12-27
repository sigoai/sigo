import { expect, test } from "vitest";

import type { LocalTask, TaskAttempt } from "./local-tasks.ts";
import { cancelTaskQuestion, taskDetailsView } from "./task-details.ts";

const running: TaskAttempt = {
  id: "a1",
  state: "running",
  origin: "dispatched",
  requirementsVersion: 1,
  createdAt: 0,
};
const task: LocalTask = {
  id: "t1",
  botId: "iris",
  title: "Remove the old payment code",
  description: "Nobody uses it.\n\n- [ ] Tests pass",
  checklist: ["Tests pass"],
  requirementsVersion: 3,
  state: "working",
  attempts: [running],
  revisions: [],
  openDecisions: [],
  keptWorktrees: [],
  agentRequests: [],
};
const context = { botName: "Iris", computer: "Studio", now: 0, offline: false };
const lent = {
  terminal: { coreId: "core", terminalId: "t" },
  terminalTitle: "wrap-up",
  inUse: true,
  lentAt: 0,
  lentOn: "",
  giving: "waits_for_agent",
} as const;

test("a Task at work says that its agent does not get a change now", () => {
  expect(taskDetailsView(task, context)).toEqual({
    what: "Working",
    version: 3,
    title: "Remove the old payment code",
    about: "Nobody uses it.",
    checks: ["Tests pass"],
    says: "The agent at work does not get what you change here. It counts from the next time that an agent starts on this Task.",
    canEdit: true,
    canTell: false,
  });
});

test("nobody works on it, so the Bot can be told what to do", () => {
  expect(taskDetailsView({ ...task, state: "nobody_working" }, context)).toMatchObject({
    what: "Nobody working",
    says: "Nobody works on this Task now. Tell Iris what to do next, or cancel it.",
    canTell: true,
  });
});

test("the agent in a Lent terminal does get a change", () => {
  expect(taskDetailsView({ ...task, lent }, context)?.says).toContain(
    "The agent gets this when it next waits for a message.",
  );
  const drafting = { ...task, lent: { ...lent, giving: "drafting" as const } };
  expect(taskDetailsView(drafting, context)).toMatchObject({
    canEdit: false,
    says: "Iris still writes this Task from the conversation in the terminal.",
  });
});

test("an offline computer takes no change", () => {
  const view = taskDetailsView(task, { ...context, offline: true });
  expect(view?.offline).toBe("You can change or cancel this when Studio is back.");
  expect(view).not.toHaveProperty("says");
});

test("a Task that is over has nothing to change", () => {
  expect(taskDetailsView({ ...task, state: "done" }, context)).toBeUndefined();
  expect(taskDetailsView({ ...task, state: "canceled" }, context)).toBeUndefined();
});

test("the question before a cancel says what happens to the agent", () => {
  const about = (of: LocalTask) => cancelTaskQuestion(of, "Iris").text;
  expect(about(task)).toBe(
    "Iris stops working on \u201cRemove the old payment code\u201d, and its agent is stopped.",
  );
  expect(about({ ...task, state: "nobody_working", attempts: [] })).toBe(
    "Iris stops working on \u201cRemove the old payment code\u201d.",
  );
  expect(about({ ...task, lent })).toBe(
    "Iris stops working on \u201cRemove the old payment code\u201d. The terminal and its agent stay as they are.",
  );
});
