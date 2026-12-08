// Shared cell reading for the pointer layer: row numbers are always "absolute rows" (scrollback 0..len-1 followed by screen rows),
// invariant to viewport scrolling; viewport row = absolute row - scrollback length + viewport scroll offset from bottom.

import type { TerminalCell, TerminalModel } from "../model.ts";

export interface CellPoint {
  /** Absolute row. */
  readonly row: number;
  readonly col: number;
}

export function comparePoints(a: CellPoint, b: CellPoint): number {
  return a.row - b.row || a.col - b.col;
}

export function lineAt(terminal: TerminalModel, row: number): TerminalCell[] | null {
  const scrollback = terminal.getScrollbackLength();
  return row < scrollback ? terminal.getScrollbackLine(row) : terminal.getLine(row - scrollback);
}

/** Display text of a cell; returns empty string for wide-char continuation cells (width 0) and space for empty cells. */
export function cellText(
  terminal: TerminalModel,
  row: number,
  col: number,
  cell: TerminalCell,
): string {
  if (cell.width === 0) return "";
  if (cell.codepoint === 0) return " ";
  if (cell.grapheme_len > 0) {
    const scrollback = terminal.getScrollbackLength();
    return row < scrollback
      ? terminal.getScrollbackGraphemeString(row, col)
      : terminal.getGraphemeString(row - scrollback, col);
  }
  return String.fromCodePoint(cell.codepoint);
}

/** Text within the closed [start, end] range: trailing whitespace is trimmed per line, joined with \n. */
export function readText(terminal: TerminalModel, start: CellPoint, end: CellPoint): string {
  const lines: string[] = [];
  for (let row = start.row; row <= end.row; row++) {
    const cells = lineAt(terminal, row) ?? [];
    const from = row === start.row ? start.col : 0;
    const to = row === end.row ? Math.min(end.col, cells.length - 1) : cells.length - 1;
    let text = "";
    for (let col = from; col <= to; col++) {
      const cell = cells[col];
      text += cell ? cellText(terminal, row, col, cell) : " ";
    }
    lines.push(text.trimEnd());
  }
  return lines.join("\n");
}
