import { expect, test } from "vitest";

import { localTaskHome, localTaskPage, type LocalTask, type TaskAttempt } from "./contract.ts";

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

const context = { agent: "claude-code", now } as const;

test("a Task that has not started says which files it waits for", () => {
  const file = (name: string, state: "awaited" | "kept") => ({
    conversationId: "conv_1",
    attachment: {
      id: name,
      name,
      mediaType: "text/csv",
      size: 1,
      kind: { type: "file" as const },
      bytes:
        state === "kept"
          ? { state }
          : { state, environmentId: "env_old", computerName: "MacBook Pro" },
      quoted: false,
    },
  });
  const line = (state: TaskAttempt["state"], ...attachments: ReturnType<typeof file>[]) =>
    localTaskHome(
      [task("t", { state: "working", attempts: [{ ...attempt, state }], attachments })],
      {
        ...context,
      },
    ).now[0]?.line;
  const kept = file("a.png", "kept");
  expect(line("queued", kept, file("receipts.csv", "awaited"))).toBe(
    "Waits for \u2068receipts.csv\u2069",
  );
  expect(line("queued", file("b", "awaited"), kept, file("c", "awaited"))).toBe(
    "Waits for 2 files",
  );
  expect(line("queued", kept)).toBe("Starts next");
  expect(line("running", file("b", "awaited"))).toBe("Claude Code is working on it");
});

test("what goes on comes first, what needs the owner before the rest, each with one sentence", () => {
  const home = localTaskHome(
    [
      task("open", {}),
      task("runs", { state: "working", attempts: [attempt] }),
      task("queued", { state: "working", attempts: [{ ...attempt, state: "queued" }] }),
      task("left", { attempts: [{ ...attempt, state: "canceled", endedAt: 95 * MINUTE }] }),
      task("review", {
        state: "needs_you",
        attempts: [{ ...attempt, state: "delivered" }],
        revisions: [revision(1, "open", 82 * MINUTE)],
        openDecisions: [{ kind: "review", revision: 1 }],
      }),
      task("failed", {
        state: "needs_you",
        attempts: [{ ...attempt, state: "lost", endedAt: 95 * MINUTE }],
        openDecisions: [{ kind: "failure", attemptId: "a1" }],
      }),
      task("gone", { state: "canceled" }),
    ],
    context,
  );
  expect(home.now.map(({ id, line, sign }) => [id, line, sign])).toEqual([
    ["review", "Ready for you to look at", "needs"],
    ["failed", "Needs your answer", "needs"],
    ["runs", "Claude Code is working on it", "working"],
    ["queued", "Starts next", undefined],
    ["left", "Nobody is working on it", undefined],
  ]);
  expect(home.notStarted).toEqual([{ id: "open", title: "Task open" }]);
  expect(home.done).toEqual([]);
});

test("a computer that is away stops the work, and nothing claims to go on", () => {
  const [row] = localTaskHome([task("runs", { state: "working", attempts: [attempt] })], {
    ...context,
    offline: "MacBook Pro",
  }).now;
  expect(row).toMatchObject({ line: "Goes on when MacBook Pro is back" });
  expect(row?.sign).toBeUndefined();
});

test("done Tasks have the newest first, and a name is enough for them", () => {
  const done = (id: string, at: number) =>
    task(id, {
      state: "done",
      acceptedRevision: 1,
      revisions: [revision(1, "accepted", at)],
    });
  const home = localTaskHome([done("old", 10 * MINUTE), done("new", 50 * MINUTE)], context);
  expect(home.done).toEqual([
    { id: "new", title: "Task new" },
    { id: "old", title: "Task old" },
  ]);
});

test("the page of a Task tells what happened, the newest first, and counts what was checked", () => {
  const page = localTaskPage(
    task("t", {
      state: "needs_you",
      checklist: ["Works in Safari", "Works in Chrome"],
      attempts: [
        {
          ...attempt,
          state: "delivered",
          evidence: {
            changes: captured,
            checks: [
              {
                item: "Works in Safari",
                verdict: "met",
                basis: { kind: "command", command: "pnpm test", ending: "0", output: "14 passed" },
              },
            ],
          },
        },
      ],
      revisions: [{ ...revision(1, "open", 82 * MINUTE), summary: "Fixed the click." }],
      openDecisions: [{ kind: "review", revision: 1 }],
    }),
    { ...context, botName: "Iris" },
  );
  expect(page.moments.map(({ by, text, said, when }) => [by, text, said, when])).toEqual([
    ["claude-code", "Ready for you to look at", undefined, undefined],
    ["claude-code", "Claude Code brought a result", "Fixed the click.", "18m"],
    ["bot", "Iris gave it to Claude Code", undefined, "1h"],
  ]);
  expect(page.result).toMatchObject({ revision: 1, attemptId: "a1", captured });
  expect(page.checks).toHaveLength(2);
});

test("the page of a Task has what was said about it between what happened, and nothing about how", () => {
  const item = { botId: "iris", conversationId: "c", turnId: "t" };
  const page = localTaskPage(
    task("t", { state: "working", attempts: [attempt] }),
    { ...context, botName: "Iris" },
    [
      {
        ...item,
        kind: "user_message",
        id: "m1",
        seq: 1,
        text: "How far is it?",
        source: { kind: "trusted_device" },
        createdAt: attempt.createdAt + MINUTE,
      },
      {
        ...item,
        kind: "activity_summary",
        id: "m2",
        seq: 2,
        label: "Worked for 4s",
        durationMs: 4000,
        entries: [],
        createdAt: attempt.createdAt + 2 * MINUTE,
      },
      {
        ...item,
        kind: "assistant_message",
        id: "m3",
        seq: 3,
        parts: [{ id: "reply", kind: "text", text: "**Half** way." }],
        createdAt: attempt.createdAt + 2 * MINUTE,
      },
    ],
  );
  expect(page.moments.slice(1).map(({ text, said, wrote }) => said ?? wrote ?? text)).toEqual([
    "**Half** way.",
    "How far is it?",
    "Iris gave it to Claude Code",
  ]);
});
