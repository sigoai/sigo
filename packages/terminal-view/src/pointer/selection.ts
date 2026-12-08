// Selection model (SIGO-152). Did not reuse ghostty-web's SelectionManager; see top of controller.ts for rationale.
// Stores only absolute endpoint positions; the renderer reads viewport coordinates via `renderTarget`, matching the four methods called by SelectionManager.

import type { TerminalModel } from "../model.ts";
import { cellText, comparePoints, lineAt, readText } from "./cells.ts";
import type { CellPoint } from "./cells.ts";

export interface SelectionViewport {
  terminal(): TerminalModel;
  /** Number of rows scrolled back from the bottom of the viewport. */
  offset(): number;
  rows(): number;
  cols(): number;
}

/** Viewport coordinates used by the renderer to read selection (closed interval); for `rectangle`, endpoints are top-left and bottom-right corners (SIGO-192). */
export interface ViewportSelection {
  startCol: number;
  startRow: number;
  endCol: number;
  endRow: number;
  rectangle: boolean;
}

/** Selection interface actually called by CanvasRenderer. */
export interface SelectionRenderTarget {
  hasSelection(): boolean;
  getSelectionCoords(): ViewportSelection | null;
  getDirtySelectionRows(): Set<number>;
  clearDirtySelectionRows(): void;
}

const WORD = /[\p{L}\p{N}_-]/u;

export class Selection {
  readonly #viewport: SelectionViewport;
  readonly #dirtyRows = new Set<number>();
  #anchor: CellPoint | null = null;
  #head: CellPoint | null = null;
  /** Rectangular selection (SIGO-192). */
  #rectangle = false;

  readonly renderTarget: SelectionRenderTarget = {
    hasSelection: () => this.hasSelection(),
    getSelectionCoords: () => this.#viewportRange(),
    getDirtySelectionRows: () => this.#dirtyRows,
    clearDirtySelectionRows: () => this.#dirtyRows.clear(),
  };

  constructor(viewport: SelectionViewport) {
    this.#viewport = viewport;
  }

  hasSelection(): boolean {
    return this.#anchor !== null && this.#head !== null;
  }

  text(): string {
    const range = this.#range();
    if (!range) return "";
    const terminal = this.#viewport.terminal();
    if (!this.#rectangle) return readText(terminal, range.start, range.end);
    const left = Math.min(range.start.col, range.end.col);
    const right = Math.max(range.start.col, range.end.col);
    const lines: string[] = [];
    for (let row = range.start.row; row <= range.end.row; row++)
      lines.push(readText(terminal, { row, col: left }, { row, col: right }));
    return lines.join("\n");
  }

  /** Convert viewport row and column to absolute position. */
  toAbsolute(viewportRow: number, col: number): CellPoint {
    const scrollback = this.#viewport.terminal().getScrollbackLength();
    return { row: scrollback + viewportRow - this.#viewport.offset(), col };
  }

  set(anchor: CellPoint, head: CellPoint, rectangle = false): void {
    this.#markDirty();
    this.#anchor = anchor;
    this.#head = head;
    this.#rectangle = rectangle;
    this.#markDirty();
  }

  extendTo(head: CellPoint): void {
    if (!this.#anchor) return;
    this.set(this.#anchor, head, this.#rectangle);
  }

  selectWord(at: CellPoint): void {
    const terminal = this.#viewport.terminal();
    const cells = lineAt(terminal, at.row);
    if (!cells) return;
    const isWord = (col: number): boolean => {
      const cell = cells[col];
      if (!cell) return false;
      // Trailing placeholder cell of a wide character counts as part of the preceding character.
      if (cell.width === 0) return col > 0 && isWord(col - 1);
      return WORD.test(cellText(terminal, at.row, col, cell));
    };
    if (!isWord(at.col)) {
      this.set(at, at);
      return;
    }
    let start = at.col;
    while (start > 0 && isWord(start - 1)) start--;
    let end = at.col;
    while (end < cells.length - 1 && isWord(end + 1)) end++;
    this.set({ row: at.row, col: start }, { row: at.row, col: end });
  }

  selectLine(row: number): void {
    this.set({ row, col: 0 }, { row, col: this.#viewport.cols() - 1 });
  }

  clear(): void {
    if (!this.hasSelection()) return;
    this.#markDirty();
    this.#anchor = null;
    this.#head = null;
    this.#rectangle = false;
  }

  #range(): { start: CellPoint; end: CellPoint } | null {
    if (!this.#anchor || !this.#head) return null;
    return comparePoints(this.#anchor, this.#head) <= 0
      ? { start: this.#anchor, end: this.#head }
      : { start: this.#head, end: this.#anchor };
  }

  #viewportRange(): ViewportSelection | null {
    const range = this.#range();
    if (!range) return null;
    const shift = this.#viewport.offset() - this.#viewport.terminal().getScrollbackLength();
    const last = this.#viewport.rows() - 1;
    let startRow = range.start.row + shift;
    let endRow = range.end.row + shift;
    let startCol = range.start.col;
    let endCol = range.end.col;
    if (endRow < 0 || startRow > last) return null;
    const rectangle = this.#rectangle;
    // For rectangular selection overflowing the viewport, clamp only rows and leave columns unchanged.
    if (startRow < 0) {
      startRow = 0;
      if (!rectangle) startCol = 0;
    }
    if (endRow > last) {
      endRow = last;
      if (!rectangle) endCol = this.#viewport.cols() - 1;
    }
    return { startCol, startRow, endCol, endRow, rectangle };
  }

  #markDirty() {
    const range = this.#viewportRange();
    if (!range) return;
    for (let row = range.startRow; row <= range.endRow; row++) this.#dirtyRows.add(row);
  }
}
