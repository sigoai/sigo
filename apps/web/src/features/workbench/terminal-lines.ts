import { CELL_WORDS, EXTRA_WORDS, INFO } from "@sigo/terminal-engine/layout";
import type { VtTerminal } from "@sigo/terminal-engine/parser";

import type { PackedLines } from "./terminal-selection.ts";

/** Bit of a row's first extra word: the next row continues it. */
const WRAPPED = 0x4000_0000;
/** The longest line that a double or triple click selects as one, in rows to each side. */
const LONGEST_WRAP = 1000;

/**
 * Reads rows `first` to `last` of history and screen, 0 being the oldest one kept. With `whole`, also
 * the rows that continue them on both sides. The screen's change marks are lost: capture it in full
 * next time.
 */
export function readLines(
  source: Pick<VtTerminal, "takeScreen" | "history">,
  { first, last, whole = false }: { first: number; last: number; whole?: boolean | undefined },
): PackedLines {
  // Reading history drops the screen's change marks, so the full screen comes first.
  const screen = source.takeScreen(true);
  const cols = screen.info[INFO.cols] ?? 0;
  const scrollback = screen.info[INFO.scrollback] ?? 0;
  const width = cols * CELL_WORDS;
  const end = scrollback + (screen.info[INFO.rows] ?? 0) - 1;

  const read = (from: number, to: number): PackedLines => {
    const count = Math.max(0, to - from + 1);
    const cells = new Uint32Array(count * width);
    const extras = new Uint32Array(count * EXTRA_WORDS);
    const old = Math.max(0, Math.min(count, scrollback - from));
    if (old > 0) {
      const history = source.history(from, old);
      cells.set(history.cells.subarray(0, old * width));
      extras.set(history.extras);
    }
    const start = Math.max(0, from - scrollback);
    const stop = start + count - old;
    cells.set(screen.cells.subarray(start * width, stop * width), old * width);
    extras.set(screen.extras.subarray(start * EXTRA_WORDS, stop * EXTRA_WORDS), old * EXTRA_WORDS);
    return { top: from, cols, cells, extras };
  };
  const wraps = (row: number) => ((read(row, row).extras[0] ?? 0) & WRAPPED) !== 0;

  let top = Math.max(0, Math.min(first, end + 1));
  let bottom = Math.min(last, end);
  if (whole && top <= bottom) {
    const highest = Math.max(0, top - LONGEST_WRAP);
    const lowest = Math.min(end, bottom + LONGEST_WRAP);
    while (top > highest && wraps(top - 1)) top -= 1;
    while (bottom < lowest && wraps(bottom)) bottom += 1;
  }
  return read(top, bottom);
}
