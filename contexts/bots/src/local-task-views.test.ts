import { describe, expect, it, test } from "vitest";

import {
  eagerDiffPaths,
  failedQuestionView,
  followUpTask,
  leftoverView,
  parsePatch,
  reviewDiffView,
  reviewView,
  type CapturedChanges,
  type ChangedFile,
  type ChecklistCheck,
  type DeliveryChange,
  type DeliveryChanges,
  type LocalTask,
  type TaskAttempt,
  type TaskDeliveryRevision,
} from "./contract.ts";

const MINUTE = 60_000;
const now = 100 * MINUTE;
const context = { now, computer: { kind: "cloud" } } as const;
const untouched = { delivery: { state: "idle" }, wasOpen: true } as const;

const attempt: TaskAttempt = {
  id: "a1",
  state: "delivered",
  origin: "dispatched",
  requirementsVersion: 1,
  createdAt: now - 60 * MINUTE,
};
const revision: TaskDeliveryRevision = {
  number: 1,
  attemptId: "a1",
  review: "open",
  summary: "Fixed **it**",
  presentedAt: now - 18 * MINUTE,
};
const task: LocalTask = {
  id: "t1",
  botId: "iris",
  title: "Fix the login page",
  description: "",
  checklist: [],
  requirementsVersion: 1,
  state: "needs_you",
  attempts: [attempt],
  revisions: [revision],
  openDecisions: [{ kind: "review", revision: 1 }],
  keptWorktrees: [],
};
const captured: CapturedChanges = {
  files: [{ path: "src/login.ts", kind: "modified", lines: { added: 2, removed: 1 } }],
  totalFiles: 1,
  addedLines: 2,
  removedLines: 1,
  leftOut: [],
};

function reviewOf(changes: DeliveryChanges, checks: readonly ChecklistCheck[] = [], more = {}) {
  const evidence = { changes, checks };
  return reviewView(
    { ...task, attempts: [{ ...attempt, evidence }], ...more },
    revision,
    context,
    untouched,
  );
}

describe("a Review", () => {
  it("shows what the agent claims, what Sigo captured and since when it waits", () => {
    expect(reviewOf({ kind: "captured", ...captured })).toEqual({
      taskTitle: "Fix the login page",
      revision: 1,
      waiting: "18m",
      agentSummary: "Fixed **it**",
      checklist: [],
      changes: { kind: "files", fileCount: 1, added: 2, removed: 1, paths: ["src/login.ts"] },
      pictures: [],
      review: { state: "open", delivery: { state: "idle" } },
    });
  });

  it("says what shows a finding, and never proves an item by itself", () => {
    const { checklist } = reviewOf(
      { kind: "no_repository" },
      [
        {
          item: "Tests pass",
          finding: "met",
          basis: { kind: "command", command: "npm test", ending: "exit code 0", output: "" },
        },
        { item: "Docs", finding: "met", basis: { kind: "file", path: "README.md" } },
        { item: "Fast", finding: "not_met", note: "It takes 4 s" },
        { item: "Safari works", finding: "not_verified", note: "Nobody tried it" },
      ],
      { checklist: ["Tests pass", "Docs", "Fast", "Safari works", "Edge works"] },
    );
    expect(checklist).toEqual([
      { id: "0", text: "Tests pass", verdict: "met", basis: "npm test: exit code 0" },
      { id: "1", text: "Docs", verdict: "met", basis: "Changed file: README.md" },
      { id: "2", text: "Fast", verdict: "not_met", basis: "It takes 4 s" },
      { id: "3", text: "Safari works", verdict: "not_verified", reason: "Nobody tried it" },
      { id: "4", text: "Edge works", verdict: "not_verified" },
    ]);
  });

  it("has a long command in full once, and its first line where it shows an item", () => {
    const command = "cat > title.py <<'E'\nout = 1\nE\nnpm test";
    const basis = { kind: "command", command, ending: "ran without an error", output: "" } as const;
    const { checklist } = reviewOf({ kind: "no_repository" }, [
      { item: "Two commits", finding: "met", basis, note: "Both are there" },
      { item: "Tests pass", finding: "met", basis },
    ]);
    expect(checklist).toEqual([
      {
        id: "0",
        text: "Two commits",
        verdict: "met",
        basis: "cat > title.py <<'E'\u2026: ran without an error \u00b7 Both are there",
        wholeCommand: command,
      },
      {
        id: "1",
        text: "Tests pass",
        verdict: "met",
        basis: "The same command as for \u201cTwo commits\u201d: ran without an error",
      },
    ]);
  });

  it("says which earlier revision proved an item, and does not call it met", () => {
    const file = { kind: "file", path: "a.ts" } as const;
    const round = (number: number, checks: readonly ChecklistCheck[]) => ({
      attempt: { ...attempt, id: `a${number}`, evidence: { changes: captures, checks } },
      revision: { ...revision, number, attemptId: `a${number}` },
    });
    const captures = { kind: "no_repository" } as const;
    const rounds = [
      round(1, [
        { item: "A", finding: "met", basis: file },
        { item: "B", finding: "met", basis: file },
        { item: "C", finding: "not_verified" },
      ]),
      round(2, [
        { item: "A", finding: "not_verified" },
        { item: "B", finding: "not_met", note: "Broken" },
      ]),
      round(3, [
        { item: "A", finding: "not_verified", note: "Nobody looked" },
        { item: "B", finding: "not_verified" },
        { item: "C", finding: "not_verified" },
      ]),
    ];
    const last = { ...revision, number: 3, attemptId: "a3" };
    const { checklist } = reviewView(
      {
        ...task,
        attempts: rounds.map((one) => one.attempt),
        revisions: rounds.map((one) => one.revision),
      },
      last,
      context,
      untouched,
    );
    expect(checklist).toEqual([
      {
        id: "0",
        text: "A",
        verdict: "not_verified",
        reason: "Verified in r1, not repeated \u00b7 Nobody looked",
      },
      { id: "1", text: "B", verdict: "not_verified" },
      { id: "2", text: "C", verdict: "not_verified" },
    ]);
  });

  it.each([
    [{ kind: "no_repository" }, { kind: "no_repository" }],
    [
      { kind: "not_captured", why: "Git failed." },
      { kind: "not_captured", why: "Git failed." },
    ],
    [{ kind: "captured", ...captured, files: [], totalFiles: 0 }, { kind: "none" }],
    [
      {
        kind: "captured",
        ...captured,
        files: [],
        totalFiles: 0,
        leftOut: [{ path: "a.mov", reason: "too_large" }],
      },
      { kind: "not_captured", why: "Not captured: a.mov is too large." },
    ],
  ] as const)("tells no changes from changes it does not know, case %#", (changes, shown) => {
    expect(reviewOf(changes).changes).toEqual(shown);
  });

  it("cannot be answered while its computer is offline", () => {
    const offline = { ...context, offlineSince: now - 4 * MINUTE };
    expect(reviewView(task, revision, offline, untouched).review).toEqual({
      state: "offline",
      computer: { kind: "cloud" },
      readAgo: "4 minutes",
    });
  });

  it("stays gray where it was open, and names the newer one", () => {
    const older = { ...revision, review: "superseded", supersededBy: 2 } as const;
    const newer = { ...revision, number: 2, presentedAt: now - 2 * MINUTE };
    const both = { ...task, revisions: [older, newer] };
    const state = (wasOpen: boolean) =>
      reviewView(both, older, context, { ...untouched, wasOpen }).review;
    expect(state(true)).toEqual({ state: "superseded", by: 2, onScreen: true, when: "2m" });
    expect(state(false)).toMatchObject({ onScreen: false });
  });

  it("says that it was answered elsewhere only when this screen saw it open", () => {
    const accepted = { ...revision, review: "accepted", answeredAt: now - MINUTE } as const;
    const state = (screen: object) =>
      reviewView(task, accepted, context, { ...untouched, ...screen }).review;
    expect(state({})).toEqual({ state: "accepted", when: "1m", elsewhere: true });
    expect(state({ answeredHere: "accept" })).toEqual({ state: "accepted", when: "1m" });
    expect(state({ wasOpen: false })).toEqual({ state: "accepted", when: "1m" });
  });
});

describe("a failed Question", () => {
  const failed = (more: Partial<TaskAttempt>): TaskAttempt => ({
    ...attempt,
    id: "a2",
    state: "lost",
    origin: "restarted",
    endedAt: now - 6 * MINUTE,
    ...more,
  });
  const show = (last: TaskAttempt, more: Partial<LocalTask> = {}, screen = {}) =>
    failedQuestionView(
      {
        ...task,
        attempts: [{ ...attempt, state: "lost", failure: last.failure }, last],
        openDecisions: [{ kind: "failure", attemptId: "a2" }],
        ...more,
      },
      last,
      context,
      { ...untouched, ...screen },
    );
  const about = { taskTitle: "Fix the login page", tries: 2 };

  it.each([
    ["no_directory", "fatal: no branch", { kind: "worktree", said: "fatal: no branch", ...about }],
    ["not_started", undefined, { kind: "not_started", said: "No reason was given.", ...about }],
    ["gave_up", "No access", { kind: "gave_up", said: "No access", ...about }],
    ["terminal_gone", undefined, { kind: "lost", ...about }],
  ] as const)("names the cause %s and how often it was tried", (failure, endingNote, cause) => {
    const question = show(failed({ failure, ...(endingNote && { endingNote }) }));
    expect(question).toEqual({
      cause,
      waiting: "6m",
      state: { state: "open", delivery: { state: "idle" } },
    });
  });

  it("does not call an agent that the Bot stopped a closed terminal", () => {
    const stopped = failed({ state: "canceled", origin: "dispatched" });
    expect(show(stopped, { attempts: [stopped] }).cause).toEqual({
      kind: "stopped",
      taskTitle: "Fix the login page",
      tries: 1,
    });
  });

  it("counts only failures of the same kind", () => {
    const last = failed({ failure: "terminal_gone" });
    const first = { ...attempt, state: "lost", failure: "no_directory" } as const;
    expect(show(last, { attempts: [first, last] }).cause).toMatchObject({ kind: "lost", tries: 1 });
  });

  it("says how it was settled", () => {
    const last = failed({ failure: "gave_up" });
    const next = { ...attempt, id: "a3", createdAt: now - MINUTE };
    const settled = (origin: TaskAttempt["origin"], screen = {}) =>
      show(
        last,
        { attempts: [attempt, last, { ...next, origin }], openDecisions: [], state: "working" },
        screen,
      ).state;
    expect(settled("restarted")).toEqual({
      state: "answered",
      answer: "restart",
      when: "1m",
      elsewhere: true,
    });
    expect(settled("dispatched", { answeredHere: "tell" })).toEqual({
      state: "answered",
      answer: "tell",
      when: "1m",
    });
    expect(show(last, { openDecisions: [], state: "canceled" }).state).toEqual({
      state: "no_longer_needed",
    });
  });
});

describe("what a Worktree holds after Accept", () => {
  const kept = {
    attemptId: "a1",
    directory: "/tmp/w",
    reason: "Something changed after it.",
    changes: { ...captured, totalFiles: 3 },
    discardToken: "seen",
  };
  const accepted: LocalTask = { ...task, state: "done", acceptedRevision: 1 };

  it("lists the files and what the list leaves out", () => {
    expect(leftoverView(accepted, kept, context, { state: "idle" })).toEqual({
      revision: 1,
      directory: "/tmp/w",
      files: [{ path: "src/login.ts", kind: "modified", lines: { added: 2, removed: 1 } }],
      fileCount: 3,
      missing: ["2 more changed files are not listed."],
      canDiscard: true,
      state: { state: "open", delivery: { state: "idle" } },
    });
  });

  it("cannot be discarded while Sigo does not know what is in it", () => {
    const unknown = { attemptId: "a1", directory: "/tmp/w", reason: "Sigo cannot see all of it." };
    expect(leftoverView(accepted, unknown, context, { state: "idle" })).toMatchObject({
      files: [],
      fileCount: 0,
      missing: ["Sigo cannot see all of it."],
      canDiscard: false,
    });
  });

  it("names the follow-up Task after the first one, within the limit of a title", () => {
    expect(followUpTask(accepted, kept)).toEqual({
      title: "Follow-up: Fix the login page",
      description:
        'Go on with what "Fix the login page" left in its Worktree after the result was accepted.\n\nFiles that changed after it:\n- src/login.ts',
    });
    const long = followUpTask({ ...accepted, title: "x".repeat(200) }, kept).title;
    expect(long).toHaveLength(200);
    expect(long.endsWith("x...")).toBe(true);
  });
});

const PATCH = `diff --git a/src/login.ts b/src/login.ts
index 1..2 100644
--- a/src/login.ts
+++ b/src/login.ts
@@ -1,3 +1,4 @@ function login() {
 one
--- two
+@@ -1 +1 @@
+three
 four
@@ -20 +21 @@
-last
\\ No newline at end of file
+end
`;

describe("the diff of a Review", () => {
  test("numbers the lines, also those that look like a header", () => {
    const [first, second] = parsePatch(PATCH);
    expect(first?.lines).toEqual([
      { kind: "context", oldLine: 1, newLine: 1, text: "one" },
      { kind: "remove", oldLine: 2, newLine: null, text: "-- two" },
      { kind: "add", oldLine: null, newLine: 2, text: "@@ -1 +1 @@" },
      { kind: "add", oldLine: null, newLine: 3, text: "three" },
      { kind: "context", oldLine: 3, newLine: 4, text: "four" },
    ]);
    expect(second).toMatchObject({ oldStart: 20, oldLines: 1, newStart: 21, newLines: 1 });
    expect(second?.lines.map(({ text }) => text)).toEqual(["last", "end"]);
  });

  test("shows each file as far as it is known", () => {
    const lines = (added: number) => ({ added, removed: 0 });
    const files = [
      { path: "a.ts", kind: "modified", lines: lines(1) },
      { path: "b.ts", kind: "added", lines: lines(2) },
      { path: "long.ts", kind: "added", lines: lines(900) },
      { path: "c.ts", kind: "added", lines: lines(3) },
      { path: "d.ts", kind: "added", lines: lines(4) },
      { path: "logo.png", kind: "added" },
      { path: "app.bin", kind: "added" },
      { path: "new.ts", previousPath: "old.ts", kind: "renamed", lines: lines(0) },
    ] as const;
    const view = reviewDiffView(
      { files, totalFiles: 9, addedLines: 910, removedLines: 0, leftOut: [] },
      new Map([
        ["a.ts", { state: "read", change: { patch: "@@ -0,0 +1 @@\n+x\n" } }],
        ["c.ts", { state: "read", change: { noPatch: "gone" } }],
        ["d.ts", { state: "failed" }],
      ]),
      new Set(),
    );
    if (view.state !== "ready") throw new Error("not ready");
    expect(view.fileCount).toBe(9);
    expect(view.missing).toEqual(["1 more changed file is not listed."]);
    expect(view.files).toMatchObject([
      { path: "a.ts", kind: "lines", cutLines: 0 },
      { path: "b.ts", kind: "later", reading: true },
      { path: "long.ts", kind: "long", reading: false },
      { path: "c.ts", kind: "unread", reason: "This change is no longer on the computer." },
      { path: "d.ts", kind: "failed", reading: false },
      { path: "logo.png", kind: "picture" },
      { path: "app.bin", kind: "binary" },
      {
        path: "new.ts",
        fact: "Renamed from old.ts",
        kind: "unread",
        reason: "No lines were changed.",
      },
    ]);
  });

  describe("states what happened to a file", () => {
    const one = (
      file: Partial<ChangedFile>,
      change?: DeliveryChange,
      whole?: readonly string[],
    ) => {
      const changed: ChangedFile = {
        path: "src/a.ts",
        kind: "modified",
        lines: { added: 1, removed: 0 },
        ...file,
      };
      const view = reviewDiffView(
        { files: [changed], totalFiles: 1, addedLines: 0, removedLines: 0, leftOut: [] },
        new Map(change ? [[changed.path, { state: "read", change }]] : []),
        new Set(whole),
      );
      if (view.state !== "ready") throw new Error("not ready");
      return view.files[0];
    };
    const none = { added: 0, removed: 0 };
    const renamed = { kind: "renamed", previousPath: "lib/old.ts" } as const;

    test("also while its lines are shown", () => {
      const change = { patch: "@@ -0,0 +1 @@\n+x\n" };
      expect(one(renamed, change)).toMatchObject({
        kind: "lines",
        fact: "Renamed from lib/old.ts",
      });
      expect(one({ kind: "added" }, change)).toMatchObject({ kind: "lines", fact: "New file" });
      expect(one({ kind: "deleted" }, change)).toMatchObject({ kind: "lines", fact: "Deleted" });
      expect(one({}, change)).not.toHaveProperty("fact");
    });

    test("when it was empty", () => {
      expect(one({ kind: "added", lines: none })).toMatchObject({
        fact: "New file",
        reason: "It is empty.",
      });
      expect(one({ kind: "deleted", lines: none })).toMatchObject({
        fact: "Deleted",
        reason: "It was empty.",
      });
    });

    test("when it became a program", () => {
      const modes = (from: string, to: string) => ({ patch: `old mode ${from}\nnew mode ${to}\n` });
      const about = { kind: "unread", reason: "No lines were changed." };
      expect(one({ lines: none })).toMatchObject({ ...about, fact: "Permissions changed" });
      expect(one({ lines: none }, modes("100644", "100755"))).toMatchObject({
        ...about,
        fact: "Can be run as a program now",
      });
      expect(one({ lines: none }, modes("100755", "100644"))).toMatchObject({
        fact: "Can no longer be run as a program",
      });
      expect(one({ ...renamed, lines: none }, modes("100644", "100755"))).toMatchObject({
        fact: "Renamed from lib/old.ts \u00b7 Can be run as a program now",
      });
      // The same words in the lines of a file say nothing about the file.
      const quoted = { patch: "@@ -0,0 +1,2 @@\n+a\n+b\nnew file mode 100755\n" };
      expect(one({ kind: "added" }, quoted)).toMatchObject({ fact: "New file" });
      const script = { patch: "new file mode 100755\n@@ -0,0 +1 @@\n+x\n" };
      expect(one({ kind: "added" }, script)).toMatchObject({
        fact: "New file \u00b7 Can be run as a program",
      });
    });

    test("is read for a file without changed lines", () => {
      expect(eagerDiffPaths({ files: [{ path: "a.sh", kind: "modified", lines: none }] })).toEqual(
        new Set(["a.sh"]),
      );
    });

    test("how many lines are missing, until the person asks for them", () => {
      const lines = Array.from({ length: 4100 }, (_, at) => `${at < 4050 ? "+" : " "}${at}`);
      const change = { patch: `@@ -1,50 +1,4100 @@\n${lines.join("\n")}\n` };
      const file = { lines: { added: 4050, removed: 0 } };
      expect(one(file, change)).toMatchObject({ kind: "lines", cutLines: 100 });
      const whole = one(file, change, ["src/a.ts"]);
      expect(whole).toMatchObject({ kind: "lines", cutLines: 0 });
      expect(whole.kind === "lines" && whole.hunks[0]?.lines.length).toBe(4100);
    });

    test("where to see a change that the computer does not send", () => {
      expect(one({}, { noPatch: "too_long" })).toMatchObject({
        reason:
          "This change is too long to show here. To see it, open src/a.ts where the agent worked.",
      });
    });
  });
});
