// @vitest-environment node
import { CELL_WORDS, EXTRA_WORDS, INFO, INFO_WORDS } from "@sigo/terminal-engine/layout";
import { expect, test } from "vitest";

import { readLines } from "./terminal-lines.ts";

const COLS = 2;
const WRAPPED = 0x4000_0000;

/** Rows are numbers, packed as the codepoint of every cell. Negative ones continue in the next row. */
function terminal(history: number[], screen: number[]) {
  const pack = (rows: number[]) => ({
    cells: Uint32Array.from(rows.flatMap((row) => Array(COLS * CELL_WORDS).fill(Math.abs(row)))),
    extras: Uint32Array.from(
      rows.flatMap((row) => [row < 0 ? WRAPPED : 0, ...Array(EXTRA_WORDS - 1).fill(0)]),
    ),
  });
  return {
    takeScreen() {
      const info = new Uint32Array(INFO_WORDS);
      info[INFO.cols] = COLS;
      info[INFO.rows] = screen.length;
      info[INFO.scrollback] = history.length;
      return { info, rows: Uint16Array.from(screen.keys()), ...pack(screen) };
    },
    history(start: number, count: number) {
      const rows = history.slice(start, start + count);
      return { start, rows: rows.length, cols: COLS, ...pack(rows) };
    },
  };
}

const rows = ({ top, cells }: ReturnType<typeof readLines>) => ({
  top,
  rows: [...cells].filter((_, at) => at % (COLS * CELL_WORDS) === 0),
});

test("reads across the end of the history, and only what is there", () => {
  const source = terminal([1, 2, 3], [4, 5]);
  expect(rows(readLines(source, { first: 1, last: 3 }))).toEqual({ top: 1, rows: [2, 3, 4] });
  expect(rows(readLines(source, { first: 4, last: 9 }))).toEqual({ top: 4, rows: [5] });
  expect(rows(readLines(source, { first: -5, last: 0 }))).toEqual({ top: 0, rows: [1] });
  expect(rows(readLines(source, { first: -5, last: -2 }))).toEqual({ top: 0, rows: [] });
});

test("reads a whole line that wraps from the history into the screen", () => {
  const source = terminal([1, -2, -3], [-4, 5, 6]);
  const whole = { top: 1, rows: [2, 3, 4, 5] };
  expect(rows(readLines(source, { first: 1, last: 1, whole: true }))).toEqual(whole);
  expect(rows(readLines(source, { first: 4, last: 4, whole: true }))).toEqual(whole);
  expect(rows(readLines(source, { first: 5, last: 5, whole: true }))).toEqual({
    top: 5,
    rows: [6],
  });
});
