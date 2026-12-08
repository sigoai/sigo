// Text source for screen-reader layer (SIGO-188): read plain text of viewport and screen lines, and diff two screens to compute "new output".
// Row indexing matches the pointer layer (pointer/cells.ts): absolute row = scrollback 0..len-1 followed by screen rows.
import type { TerminalModel } from "../model.ts";
import { readText } from "../pointer/cells.ts";

function lineText(terminal: TerminalModel, row: number, cols: number): string {
  if (row < 0) return "";
  return readText(terminal, { row, col: 0 }, { row, col: cols - 1 });
}

/**
 * Visible `rows` lines in the viewport: screen rows when pinned at bottom; when scrolled back, top rows are history and screen rows shift down
 * (matches CanvasRenderer and external renderer overlay: viewport row y = absolute row `scrollbackLength - offset + y`).
 */
export function viewportLines(
  terminal: TerminalModel,
  cols: number,
  rows: number,
  offset: number,
): string[] {
  const first = terminal.getScrollbackLength() - offset;
  return Array.from({ length: rows }, (_, y) => lineText(terminal, first + y, cols));
}

/** The `rows` lines currently on the screen (unaffected by scrollback offset, used to detect new output). */
export function screenLines(terminal: TerminalModel, cols: number, rows: number): string[] {
  const first = terminal.getScrollbackLength();
  return Array.from({ length: rows }, (_, y) => lineText(terminal, first + y, cols));
}

export interface NewOutput {
  /** Newly appeared text fragments from top to bottom; for continuations on the same line, includes only the appended suffix. */
  readonly chunks: readonly string[];
  /** Estimated number of new lines: fragment count plus lines that scrolled off-screen between checks and can no longer be read. */
  readonly lines: number;
}

/**
 * How many lines the screen shifted up: if scrollback grew, use the growth clamped to screen height; otherwise (alt-screen apps, full scrollback),
 * find the smallest upward shift s such that the old screen from row s matches the new screen line-for-line (allowing the last overlapping row to be extended), with at least one non-empty row.
 */
function shiftOf(previous: readonly string[], next: readonly string[], scrolled: number): number {
  const rows = Math.min(previous.length, next.length);
  if (scrolled > 0) return Math.min(scrolled, rows);
  for (let shift = 1; shift < rows; shift++) {
    let matched = true;
    let content = false;
    for (let y = 0; y < rows - shift - 1; y++) {
      if (previous[y + shift] !== next[y]) {
        matched = false;
        break;
      }
      if (next[y]) content = true;
    }
    if (matched && content) return shift;
  }
  return 0;
}

/**
 * New output between two screen snapshots. `scrolled` is the scrollback length delta. Compare the shifted old screen against the new screen line by line:
 * unchanged lines are skipped; when the old line is a prefix of the new line (continuation/echo), emit only the appended suffix; when the new line is a prefix of the old line (backspace erasure), skip;
 * otherwise emit the full line. Empty lines are ignored.
 */
export function newOutput(
  previous: readonly string[],
  next: readonly string[],
  scrolled: number,
): NewOutput {
  const shift = shiftOf(previous, next, scrolled);
  const chunks: string[] = [];
  for (const [y, line] of next.entries()) {
    const old = previous[y + shift] ?? "";
    if (line === old || !line) continue;
    if (line.startsWith(old)) chunks.push(line.slice(old.length));
    else if (!old.startsWith(line)) chunks.push(line);
  }
  // The shifted rows were already on the old screen; extra lines added to scrollback are new output that scrolled past between checks.
  const lost = Math.max(0, scrolled - shift);
  return { chunks, lines: chunks.length + lost };
}
