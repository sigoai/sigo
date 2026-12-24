import { expect, test, vi } from "vitest";

import { TerminalSelection, type LineSource, type PackedLines } from "./terminal-selection.ts";

const packed = (top: number): PackedLines => ({
  top,
  cols: 80,
  cells: new Uint32Array(0),
  extras: new Uint32Array(0),
});

function setup() {
  const log: string[] = [];
  let answer: ((lines: PackedLines) => void) | undefined;
  const lines = vi.fn<LineSource["lines"]>(() => new Promise((resolve) => (answer = resolve)));
  let rows: Uint32Array | undefined;
  const selection = new TerminalSelection({
    rules: {
      begin: (line, col, rectangle) => log.push(`begin ${line}:${col} ${rectangle}`),
      selectAround: (unit, line, col, top) => log.push(`${unit} ${line}:${col} from ${top}`),
      extend: (line, col) => log.push(`extend ${line}:${col}`),
      finish: () => log.push("finish") > 0,
      clear: () => false,
      rows: () => rows,
      text: (top) => `text from ${top}`,
      visible: () => new Uint16Array(0),
      free: () => undefined,
    },
    source: { lines },
    changed: () => undefined,
  });
  return {
    log,
    lines,
    selection,
    select: (first: number, last: number) => (rows = Uint32Array.of(first, last)),
    answer: async (top: number) => {
      answer?.(packed(top));
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

test("a double click selects when the line arrives, with the drag that came before it", async () => {
  const { log, lines, selection, answer } = setup();
  selection.press({ line: 12, col: 4 }, "word");
  selection.extend({ line: 13, col: 9 });
  selection.release();
  expect(log).toEqual([]);
  await answer(11);
  expect(lines).toHaveBeenCalledWith(12, 12, true);
  expect(log).toEqual(["word 12:4 from 11", "extend 13:9", "finish"]);
});

test("a new press drops the line of the one before", async () => {
  const { log, selection, answer } = setup();
  selection.press({ line: 12, col: 4 }, "line");
  selection.press({ line: 20, col: 1 }, "character");
  await answer(12);
  selection.release();
  expect(log).toEqual(["begin 20:1 false", "finish"]);
});

test("the text comes from the selected lines", async () => {
  const { lines, selection, select, answer } = setup();
  expect(selection.text()).toBeUndefined();
  select(3, 7);
  const text = selection.text();
  await answer(3);
  await expect(text).resolves.toBe("text from 3");
  expect(lines).toHaveBeenCalledWith(3, 7);
});

test("a copy right after a double click waits for the word", async () => {
  const { selection, select, answer } = setup();
  selection.press({ line: 12, col: 4 }, "word");
  selection.release();
  const text = selection.text();
  select(12, 12);
  await answer(11);
  await vi.waitFor(() => answer(12));
  await expect(text).resolves.toBe("text from 12");
});
