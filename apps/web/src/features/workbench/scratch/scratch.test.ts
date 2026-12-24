// @vitest-environment node
import type { ScratchSummonReceipt, ScratchSummonTarget } from "@sigo/terminals/contract";
import { expect, test } from "vitest";

import { Scratch, type ScratchRoot } from "./scratch.ts";

const at = { environmentId: "computer", coreId: "core" };
const root = (key: string): ScratchRoot => ({
  key,
  target: { kind: "terminal", reference: { ...at, terminalId: key } },
});
const receipt = (terminalId: string, path = `/code/${terminalId}`): ScratchSummonReceipt => ({
  reference: { ...at, terminalId },
  root: path,
  name: path.split("/").at(-1) ?? "",
});

/** A computer that answers when the test says so. */
function computer() {
  const asked: {
    target: ScratchSummonTarget;
    signal: AbortSignal;
    answer: (receipt: ScratchSummonReceipt) => Promise<void>;
    refuse: () => Promise<void>;
  }[] = [];
  const removed: string[] = [];
  const settled = () => new Promise<void>((resolve) => setTimeout(resolve));
  const scratch = new Scratch({
    summon: (target, signal) =>
      new Promise((resolve, reject) => {
        asked.push({
          target,
          signal,
          answer: (value) => (resolve(value), settled()),
          refuse: () => (reject(new Error("no")), settled()),
        });
      }),
    remove: async ({ terminalId }) => void removed.push(terminalId),
  });
  const shown = () => {
    const { open, session, phase } = scratch.store.getState();
    return { open, terminal: session?.reference.terminalId, phase };
  };
  return { asked, removed, scratch, shown };
}

test("opens at once and shows the shell when the computer names it", async () => {
  const { asked, scratch, shown } = computer();
  scratch.open(root("a"));
  expect(shown()).toEqual({ open: true, terminal: undefined, phase: "opening" });
  expect(asked[0]?.target).toEqual(root("a").target);
  await asked[0]?.answer(receipt("s1"));
  expect(shown()).toEqual({ open: true, terminal: "s1", phase: "ready" });
});

test("hiding keeps the shell, and the same root shows it again without asking", async () => {
  const { asked, removed, scratch, shown } = computer();
  scratch.open(root("a"));
  await asked[0]?.answer(receipt("s1"));
  scratch.hide();
  expect(shown()).toEqual({ open: false, terminal: "s1", phase: "ready" });
  expect(removed).toEqual([]);
  scratch.open(root("a"));
  expect(shown()).toEqual({ open: true, terminal: "s1", phase: "ready" });
  expect(asked).toHaveLength(1);
});

test("an answer that comes after hiding does not open it again", async () => {
  const { asked, scratch, shown } = computer();
  scratch.open(root("a"));
  scratch.hide();
  expect(asked[0]?.signal.aborted).toBe(true);
  await asked[0]?.answer(receipt("s1"));
  expect(shown()).toEqual({ open: false, terminal: undefined, phase: "ready" });
});

test("opening over another root never shows the shell of the last one", async () => {
  const { asked, scratch, shown } = computer();
  scratch.open(root("a"));
  await asked[0]?.answer(receipt("s1"));
  scratch.hide();
  scratch.open(root("b"));
  expect(shown()).toEqual({ open: true, terminal: undefined, phase: "opening" });
  await asked[1]?.answer(receipt("s2"));
  expect(shown().terminal).toBe("s2");
});

test("an open one follows the focus to another root, and only the last answer counts", async () => {
  const { asked, scratch, shown } = computer();
  scratch.follow(root("a"));
  expect(asked, "a closed one follows nothing").toEqual([]);
  scratch.open(root("a"));
  await asked[0]?.answer(receipt("s1"));
  scratch.follow(root("a"));
  expect(asked).toHaveLength(1);
  scratch.follow(root("b"));
  expect(shown().terminal, "the shell stays until the other one is there").toBe("s1");
  scratch.follow(root("c"));
  await asked[1]?.answer(receipt("s2"));
  expect(shown().terminal).toBe("s1");
  await asked[2]?.answer(receipt("s3"));
  expect(shown()).toEqual({ open: true, terminal: "s3", phase: "ready" });
});

test("only one that the person opened takes the keyboard", async () => {
  const { asked, scratch } = computer();
  const takes = () => scratch.store.getState().takes;
  scratch.open(root("a"));
  // Its folder became known before the shell did.
  scratch.follow(root("a2"));
  expect(takes()).toBe(true);
  await asked[1]?.answer(receipt("s1"));
  expect(takes()).toBe(true);
  scratch.follow(root("b"));
  await asked[2]?.answer(receipt("s2"));
  expect(takes()).toBe(false);
  scratch.hide();
  scratch.open(root("b"));
  expect(takes()).toBe(true);
});

test("a pane in the same repository keeps the session as it is", async () => {
  const { asked, scratch } = computer();
  scratch.open(root("a"));
  await asked[0]?.answer(receipt("s1"));
  const { session } = scratch.store.getState();
  scratch.follow(root("b"));
  await asked[1]?.answer(receipt("s1"));
  expect(scratch.store.getState().session).toBe(session);
});

test("a shell that exits hides the sheet and is removed; the next one is new", async () => {
  const { asked, removed, scratch, shown } = computer();
  scratch.open(root("a"));
  await asked[0]?.answer(receipt("s1"));
  scratch.ended(receipt("s1").reference);
  scratch.ended(receipt("s1").reference);
  expect(shown()).toEqual({ open: false, terminal: undefined, phase: "ready" });
  expect(removed).toEqual(["s1"]);
  scratch.open(root("a"));
  expect(asked).toHaveLength(2);
});

test("after it became a pane, the next one is new and the shell is not removed", async () => {
  const { asked, removed, scratch, shown } = computer();
  scratch.open(root("a"));
  await asked[0]?.answer(receipt("s1"));
  scratch.placed();
  expect(shown()).toEqual({ open: false, terminal: undefined, phase: "ready" });
  expect(removed).toEqual([]);
  scratch.open(root("a"));
  expect(asked).toHaveLength(2);
});

test("a failure stays in the sheet, and trying again asks for the same root", async () => {
  const { asked, scratch, shown } = computer();
  scratch.open(root("a"));
  await asked[0]?.refuse();
  expect(shown()).toEqual({ open: true, terminal: undefined, phase: "failed" });
  scratch.retry();
  expect(shown().phase).toBe("opening");
  expect(asked[1]?.target).toEqual(root("a").target);
  await asked[1]?.answer(receipt("s1"));
  expect(shown().terminal).toBe("s1");
});

test("each opening starts small", async () => {
  const { scratch } = computer();
  scratch.open(root("a"));
  scratch.toggleZoom();
  expect(scratch.store.getState().zoomed).toBe(true);
  scratch.hide();
  scratch.open(root("a"));
  expect(scratch.store.getState().zoomed).toBe(false);
});

test("makes room for something that opens over the panes, and stays open", async () => {
  const { asked, scratch } = computer();
  scratch.open(root("a"));
  await asked[0]?.answer(receipt("s1"));
  scratch.toggleZoom();
  scratch.unzoom();
  expect(scratch.store.getState()).toMatchObject({ open: true, zoomed: false });
});
