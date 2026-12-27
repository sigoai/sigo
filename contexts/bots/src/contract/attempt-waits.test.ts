import { expect, test } from "vitest";

import { attemptWaits } from "./attempt-waits.ts";
import type { LocalTask, TaskAttempt, TaskAttemptState } from "./local-tasks.ts";

const attempt = (state: TaskAttemptState, limitResetsAt?: number): TaskAttempt => ({
  id: state,
  state,
  requirementsVersion: 1,
  createdAt: 1,
  ...(limitResetsAt !== undefined && { limitResetsAt }),
});

function task(id: string, ...attempts: readonly TaskAttempt[]): LocalTask {
  return {
    id,
    botId: "iris",
    title: `Task ${id}`,
    description: "",
    checklist: [],
    requirementsVersion: 1,
    state: "working",
    attempts,
    revisions: [],
    openDecisions: [],
    agentRequests: [],
  };
}

test("only the latest Attempt of a Task says what the Task waits for, oldest Task first", () => {
  const now = new Date(2026, 0, 5, 9).getTime();
  const limitResetsAt = new Date(2026, 0, 5, 15, 40).getTime();
  const waits = attemptWaits(
    [
      task("new", attempt("waiting_for_limit", limitResetsAt)),
      task("running", attempt("delivered"), attempt("running")),
      task("old", attempt("lost"), attempt("queued")),
      task("empty"),
    ],
    now,
  );
  expect(waits.map(({ taskTitle, state }) => [taskTitle, state])).toEqual([
    ["Task old", "Queued"],
    ["Task new", "Waiting for agent limit"],
  ]);
  expect(waits[1]?.until).toMatch(/^Goes on at \D*(15|03):40/);
  expect(waits[1]?.until).not.toContain("Jan");
});

test("a reset on another day names the day", () => {
  const now = new Date(2026, 0, 5, 9).getTime();
  const limitResetsAt = new Date(2026, 0, 8, 9).getTime();
  const waiting = [task("t", attempt("waiting_for_limit", limitResetsAt))];
  const elsewhere = attemptWaits(waiting, now)[0]?.until;
  expect(elsewhere).toContain("8");
  expect(elsewhere).not.toBe(attemptWaits(waiting, limitResetsAt)[0]?.until);
});

test("work whose terminal cannot be reached says so before anything else", () => {
  const away = (id: string, state: TaskAttemptState): LocalTask => ({
    ...task(id, attempt(state)),
    coreUnreachable: true,
  });
  const waits = attemptWaits([away("limit", "waiting_for_limit"), away("work", "running")], 0);
  expect(waits.map(({ taskTitle, state, until }) => [taskTitle, state, until])).toEqual([
    ["Task work", "No connection to herdr-core", "Goes on by itself when herdr-core runs again"],
    ["Task limit", "No connection to herdr-core", "Goes on by itself when herdr-core runs again"],
  ]);
  expect(attemptWaits([task("work", attempt("running"))], 0)).toEqual([]);
});
