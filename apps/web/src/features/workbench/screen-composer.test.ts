import { CELL_WORDS, CURSOR, EXTRA_WORDS, INFO, INFO_WORDS } from "@sigo/terminal-engine/layout";
// @vitest-environment node
import type { ScreenUpdate, VtHistory } from "@sigo/terminal-engine/parser";
import { expect, test } from "vitest";

import { ScreenComposer } from "./screen-composer.ts";

const COLS = 2;

/** Lines are numbers, packed as the codepoint of every cell, so a row is easy to recognize. */
function terminal(history: number[], screen: number[], cursorY = 0) {
  let dirty = new Set(screen.keys());
  const cellsOf = (lines: number[]) =>
    Uint32Array.from(lines.flatMap((line) => Array<number>(COLS * CELL_WORDS).fill(line)));
  const extrasOf = (lines: number[]) =>
    Uint32Array.from(lines.flatMap((line) => Array<number>(EXTRA_WORDS).fill(line)));
  return {
    print(line: number) {
      const top = screen.shift();
      if (top !== undefined) history.push(top);
      screen.push(line);
      dirty = new Set(screen.keys());
    },
    replace(row: number, line: number) {
      screen[row] = line;
      dirty.add(row);
    },
    takeScreen(full = false): ScreenUpdate {
      const rows = [...screen.keys()].filter((row) => full || dirty.has(row));
      dirty.clear();
      const info = new Uint32Array(INFO_WORDS);
      info[INFO.cols] = COLS;
      info[INFO.rows] = screen.length;
      info[INFO.scrollback] = history.length;
      info[INFO.cursorY] = cursorY;
      info[INFO.cursorFlags] = CURSOR.inViewport | CURSOR.visible;
      const lines = rows.map((row) => screen[row] ?? 0);
      return { info, rows: Uint16Array.from(rows), cells: cellsOf(lines), extras: extrasOf(lines) };
    },
    history(start: number, count: number): VtHistory {
      const lines = history.slice(start, start + count);
      return {
        start,
        rows: lines.length,
        cols: COLS,
        cells: cellsOf(lines),
        extras: extrasOf(lines),
      };
    },
  };
}

function shown({ update }: { update: ScreenUpdate }) {
  return Object.fromEntries(
    [...update.rows].map((row, at) => {
      expect(update.extras[at * EXTRA_WORDS]).toBe(update.cells[at * COLS * CELL_WORDS]);
      return [row, update.cells[at * COLS * CELL_WORDS]];
    }),
  );
}

test("a window taller than the screen shows the history above it", () => {
  const screen = new ScreenComposer().take(terminal([1, 2, 3], [4, 5]), { top: "latest", rows: 4 });
  expect(shown(screen)).toEqual({ 0: 2, 1: 3, 2: 4, 3: 5 });
  expect(screen).toMatchObject({ top: 1, total: 5 });
  expect(screen.update.info[INFO.rows]).toBe(4);
  expect(screen.update.info[INFO.cursorY]).toBe(2);
});

test("following sends only the changed rows of a window inside the screen", () => {
  const source = terminal([1], [2, 3, 4]);
  const composer = new ScreenComposer();
  expect(shown(composer.take(source, { top: "latest", rows: 2 }))).toEqual({ 0: 3, 1: 4 });
  source.replace(0, 20);
  source.replace(2, 40);
  expect(shown(composer.take(source, { top: "latest", rows: 2 }))).toEqual({ 1: 40 });
  source.print(5);
  expect(shown(composer.take(source, { top: "latest", rows: 2 }))).toEqual({ 0: 40, 1: 5 });
  composer.reset();
  expect(shown(composer.take(source, { top: "latest", rows: 2 }))).toEqual({ 0: 40, 1: 5 });
});

test("a scrolled window keeps its lines while output arrives, and hides the cursor below it", () => {
  const source = terminal([1, 2, 3], [4, 5], 1);
  const composer = new ScreenComposer();
  expect(shown(composer.take(source, { top: 1, rows: 2 }))).toEqual({ 0: 2, 1: 3 });
  source.print(6);
  const screen = composer.take(source, { top: 1, rows: 2 });
  expect(shown(screen)).toEqual({ 0: 2, 1: 3 });
  expect((screen.update.info[INFO.cursorFlags] ?? 0) & CURSOR.visible).toBe(0);
  expect(screen).toMatchObject({ top: 1, total: 6 });
});

test("a window past the end or taller than everything stops at the lines there are", () => {
  const composer = new ScreenComposer();
  expect(composer.take(terminal([1], [2, 3]), { top: 9, rows: 2 })).toMatchObject({ top: 1 });
  const all = composer.take(terminal([1], [2, 3]), { top: "latest", rows: 50 });
  expect(all).toMatchObject({ top: 0, total: 3 });
  expect(all.update.info[INFO.rows]).toBe(3);
});

test("following a screen taller than the window ends at the last used row, not at empty ones", () => {
  const source = terminal([1], [2, 3, 0, 0, 0, 0]);
  const composer = new ScreenComposer();
  const start = composer.take(source, { top: "latest", rows: 3 });
  expect(shown(start)).toEqual({ 0: 2, 1: 3, 2: 0 });
  expect(start).toMatchObject({ top: 1, total: 4 });
  source.replace(3, 9);
  const later = composer.take(source, { top: "latest", rows: 3 });
  expect(shown(later)).toEqual({ 0: 3, 1: 0, 2: 9 });
  expect(later).toMatchObject({ top: 2, total: 5 });
});

test("a program that uses its last row is followed to that row", () => {
  const screen = new ScreenComposer().take(terminal([], [0, 0, 0, 7]), { top: "latest", rows: 2 });
  expect(screen).toMatchObject({ top: 2, total: 4 });
});

test("after someone else read the screen, the used rows are counted again", () => {
  const source = terminal([1], [2, 0, 0]);
  const composer = new ScreenComposer();
  composer.take(source, { top: "latest", rows: 1 });
  source.replace(2, 4);
  source.takeScreen();
  composer.reset();
  expect(composer.take(source, { top: "latest", rows: 1 })).toMatchObject({ total: 4 });
});
