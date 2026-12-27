import { expect, test } from "vitest";

import { localTaskHome, type LocalTask, type TaskAttempt } from "./contract.ts";

const MINUTE = 60_000;
const now = 100 * MINUTE;

const attempt: TaskAttempt = {
  id: "a1",
  state: "running",
  origin: "dispatched",
  requirementsVersion: 1,
  createdAt: 10 * MINUTE,
  startedAt: 90 * MINUTE,
};
const task = (id: string, more: Partial<LocalTask>): LocalTask => ({
  id,
  botId: "iris",
  title: `Task ${id}`,
  description: "",
  checklist: [],
  requirementsVersion: 1,
  state: "nobody_working",
  attempts: [],
  revisions: [],
  openDecisions: [],
  keptWorktrees: [],
  agentRequests: [],
  ...more,
});
const revision = (number: number, review: "open" | "accepted", at: number) => ({
  number,
  attemptId: "a1",
  review,
  summary: "",
  presentedAt: at,
  ...(review === "accepted" && { answeredAt: at + MINUTE }),
});
const captured = {
  kind: "captured",
  files: [],
  totalFiles: 3,
  addedLines: 142,
  removedLines: 38,
  leftOut: [],
} as const;

test("every Task is listed by who acts next, with what it waits for", () => {
  const home = localTaskHome(
    [
      task("review", {
        state: "needs_you",
        revisions: [revision(1, "open", 82 * MINUTE)],
        openDecisions: [{ kind: "review", revision: 1 }],
      }),
      task("failed", {
        state: "needs_you",
        attempts: [{ ...attempt, state: "lost", endedAt: 95 * MINUTE }],
        openDecisions: [{ kind: "failure", attemptId: "a1" }],
      }),
      task("runs", { state: "working", attempts: [attempt] }),
      task("queued", { state: "working", attempts: [{ ...attempt, state: "queued" }] }),
      task("open", {}),
      task("gone", { state: "canceled" }),
    ],
    now,
  );
  expect(home.needsYou).toEqual([
    { id: "review", title: "Task review", note: "to review \u00b7 18m" },
    { id: "failed", title: "Task failed", note: "failed \u00b7 5m" },
  ]);
  expect(home.working.map(({ id, note }) => [id, note])).toEqual([
    ["runs", "working \u00b7 10m"],
    ["queued", "waits for this computer"],
  ]);
  expect(home.nobodyWorking).toEqual([{ id: "open", title: "Task open" }]);
  expect(home.done).toEqual([]);
  expect(home.results.map(({ taskId }) => taskId)).toEqual(["review"]);
});

test("done Tasks and results have the newest first, and a result says whether it can be opened", () => {
  const done = (id: string, at: number, more: Partial<LocalTask> = {}) =>
    task(id, {
      state: "done",
      acceptedRevision: 1,
      revisions: [revision(1, "accepted", at)],
      ...more,
    });
  const home = localTaskHome(
    [
      done("old", 10 * MINUTE),
      done("new", 50 * MINUTE, {
        attempts: [{ ...attempt, state: "delivered", evidence: { changes: captured, checks: [] } }],
      }),
    ],
    now,
  );
  expect(home.done.map(({ id, note }) => [id, note])).toEqual([
    ["new", "accepted \u00b7 49m"],
    ["old", "accepted \u00b7 1h"],
  ]);
  expect(home.results).toEqual([
    {
      taskId: "new",
      attemptId: "a1",
      revision: 1,
      title: "Task new",
      presentedAt: 50 * MINUTE,
      captured,
    },
    {
      taskId: "old",
      attemptId: "a1",
      revision: 1,
      title: "Task old",
      presentedAt: 10 * MINUTE,
    },
  ]);
});
