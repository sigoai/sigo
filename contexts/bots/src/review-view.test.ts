import { describe, expect, test } from "vitest";

import {
  acceptEffect,
  changedFileNames,
  checklistView,
  failureLine,
  failureWords,
  leftoverWords,
  reviewLine,
  unprovenMark,
  verdictBasis,
  type ChecklistItemView,
  type FailureCauseView,
  type ReviewView,
} from "./contract.ts";

const met = (id: string): ChecklistItemView => ({
  id,
  text: id,
  verdict: "met",
  basis: "14 passed",
});
const notMet = (id: string): ChecklistItemView => ({
  id,
  text: id,
  verdict: "not_met",
  basis: "1 of 6 failed",
});
const open = (id: string): ChecklistItemView => ({ id, text: id, verdict: "not_verified" });
const ids = (items: readonly ChecklistItemView[]) => items.map(({ id }) => id);

describe("the checklist of a review", () => {
  test("what is not proven comes first and is never folded", () => {
    const many = [
      ...Array.from({ length: 24 }, (_, index) => met(`met-${index}`)),
      open("open-1"),
      notMet("failed"),
      open("open-2"),
    ];
    const view = checklistView(many);
    expect(ids(view.shown)).toEqual(["failed", "open-1", "open-2"]);
    expect(view.folded).toHaveLength(24);
  });

  test("ten unproven items are all shown", () => {
    const items = Array.from({ length: 10 }, (_, index) => open(`open-${index}`));
    expect(checklistView(items).shown).toHaveLength(10);
  });

  test("six items are shown whole, and a longer list of met items folds from the seventh on", () => {
    const items = (count: number) => Array.from({ length: count }, (_, index) => met(`${index}`));
    expect(checklistView(items(6)).folded).toEqual([]);
    expect(ids(checklistView(items(8)).folded)).toEqual(["6", "7"]);
  });

  test.each([
    [[], undefined, "Accept finishes the Task without a checklist. It does not merge anything."],
    [[met("a")], undefined, "Accept finishes the Task. It does not merge anything."],
    [
      [met("a"), met("b"), open("c")],
      "1 of 3 not verified",
      "Accept finishes the Task with 1 item not verified. It does not merge anything.",
    ],
    [
      [notMet("a"), met("b")],
      "1 of 2 not met",
      "Accept finishes the Task with 1 item not met. It does not merge anything.",
    ],
    [
      [open("a"), notMet("b"), open("c"), open("d")],
      "1 not met, 3 not verified",
      "Accept finishes the Task with 1 item not met and 3 not verified. It does not merge anything.",
    ],
  ])("counts what Accept includes, case %#", (items, mark, effect) => {
    expect(unprovenMark(items)).toBe(mark);
    expect(acceptEffect(items)).toBe(effect);
  });

  test("an item without a check says what the person can do", () => {
    expect(verdictBasis(open("a"), true)).toBe(
      "No check covers this. Try it yourself, or request changes.",
    );
    expect(verdictBasis(met("a"), true)).toBe("14 passed");
    const inPreview = { ...open("a"), inPreview: true } as const;
    expect(verdictBasis(inPreview, true)).toBe("No check covers this. Try it in the preview.");
    // Over a page there is no way to the preview.
    expect(verdictBasis(inPreview, false)).not.toContain("preview");
  });
});

test.each([
  [6, ["a/one.ts", "two.ts", "b/three.ts", "four.ts"], "one.ts, two.ts, three.ts and 3 more"],
  [2, ["a/one.ts", "two.ts"], "one.ts and two.ts"],
  [1, ["one.ts"], "one.ts"],
  [4, [], ""],
])("names the changed files, case %#", (fileCount, paths, names) => {
  expect(changedFileNames({ kind: "files", fileCount, added: 1, removed: 0, paths })).toBe(names);
});

test("one line says how a review ended, and none while it is on the screen", () => {
  const line = (review: ReviewView["review"]) =>
    reviewLine({
      taskTitle: "Fix Safari pay click",
      revision: 1,
      waiting: "18m",
      agentSummary: "",
      checklist: [],
      changes: { kind: "none" },
      pictures: [],
      review,
    });
  expect(line({ state: "open", delivery: { state: "idle" } })).toBeUndefined();
  expect(line({ state: "superseded", by: 2, onScreen: true, when: "2m" })).toBeUndefined();
  expect(line({ state: "superseded", by: 2, onScreen: false, when: "2m" })).toEqual({
    result: "Superseded by r2",
    note: "2m",
  });
  expect(line({ state: "accepted", when: "2m", elsewhere: true })).toEqual({
    result: "Accepted r1",
    note: "Answered elsewhere \u00b7 2m",
  });
});

describe("a failure", () => {
  const task = { taskTitle: "Fix Safari pay click", tries: 2 };
  const steps = (cause: FailureCauseView) =>
    failureWords(cause, "Iris").steps.map(({ label }) => label);

  test("offers the next steps of its cause, the way on first", () => {
    expect(steps({ kind: "worktree", said: "fatal", ...task })).toEqual([
      "Try again",
      "Tell Iris what to do\u2026",
      "Cancel Task\u2026",
    ]);
    expect(steps({ kind: "gave_up", ...task })).toEqual([
      "Tell Iris what to try\u2026",
      "Cancel Task\u2026",
    ]);
    expect(steps({ kind: "lost", ...task })[0]).toBe("Start again");
    expect(steps({ kind: "stopped", ...task })[0]).toBe("Start again");
    expect(steps({ kind: "model", model: "DeepSeek", canRetry: true })).toEqual([
      "Retry",
      "Use another model",
    ]);
  });

  test("a turn of a Routine has no Retry and does not promise one", () => {
    const words = failureWords({ kind: "model", model: "DeepSeek", canRetry: false }, "Iris");
    expect(words.steps.map(({ label }) => label)).toEqual(["Use another model", "Dismiss"]);
    expect(words.text).toBe("Nothing was changed.");
  });

  test("claims a second try only when there was one", () => {
    const text = (tries: number) =>
      failureWords({ kind: "worktree", said: "fatal", taskTitle: "T", tries }, "Iris").text;
    expect(text(2)).toBe(
      "No agent was started, and your own files were not touched. Iris tried twice.",
    );
    expect(text(1)).toBe("No agent was started, and your own files were not touched.");
  });

  test("says in one line how it was settled", () => {
    expect(
      failureLine(
        {
          cause: { kind: "gave_up", ...task },
          waiting: "6m",
          state: { state: "answered", answer: "tell", when: "2m" },
        },
        "Iris",
      ),
    ).toEqual({ result: "You told Iris what to try", note: "2m" });
  });
});

test("what is left after Accept names the revision and the count", () => {
  const words = leftoverWords({
    revision: 1,
    directory: "/tmp/w",
    files: [
      { path: "a.ts", lines: { added: 11, removed: 3 } },
      { path: "b.ts", lines: { added: 7, removed: 0 } },
    ],
    fileCount: 2,
    missing: [],
    canDiscard: true,
    state: { state: "open", delivery: { state: "idle" } },
  });
  expect(words.title).toBe("2 files changed after r1");
  expect(words.discardTitle).toBe("Discard the changes in 2 files?");
});
