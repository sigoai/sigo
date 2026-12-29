import { describe, expect, test } from "vitest";

import {
  checkedCount,
  checklistView,
  failureLine,
  failureWords,
  leftoverWords,
  reviewLine,
  settledText,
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

  test("counts what was checked once, also when nothing is missing", () => {
    expect(checkedCount([])).toBeUndefined();
    expect(checkedCount([met("a"), met("b")])).toBe("All checked");
    expect(checkedCount([met("a"), notMet("b"), open("c")])).toBe("1 of 3 checked");
  });

  test("each item says what shows it, or what the person can do", () => {
    expect(verdictBasis(met("a"))).toBe("14 passed");
    expect(verdictBasis(notMet("a"))).toBe("Does not work yet: 1 of 6 failed");
    expect(verdictBasis(open("a"))).toBe("Nobody checked this. Try it yourself.");
  });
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
    result: "Replaced by a newer one",
  });
  expect(line({ state: "accepted", when: "2m", elsewhere: true })).toEqual({
    result: "Accepted on another device",
    done: true,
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
  });

  test("claims a second try only when there was one", () => {
    const text = (tries: number) =>
      failureWords({ kind: "worktree", said: "fatal", taskTitle: "T", tries }, "Iris").text;
    expect(text(2)).toBe(
      "Git could not make a folder for it. Nothing was changed. Iris tried twice.",
    );
    expect(text(1)).toBe("Git could not make a folder for it. Nothing was changed.");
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

test("what is left after Accept says how much", () => {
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
  expect(words.title).toBe("2 files changed after you accepted");
  expect(words.discardTitle).toBe("Discard the changes in 2 files?");
});

test("a settled line without a time says only the result", () => {
  expect(settledText({ result: "Accepted", done: true })).toBe("Accepted");
  expect(settledText({ result: "Allowed", note: "2 min ago" })).toBe("Allowed \u00b7 2 min ago");
});
