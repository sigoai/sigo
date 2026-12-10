// Terminal state for tests (`@sigo/terminal-view/testing`): ExternalTerminalModel reading @sigo/terminal-vt screen SAB,
// matching the shape of the workbench local rendering path's screen model (ADR-0028), fetching history lines synchronously from
// VtTerminal on the same thread (no parser worker in tests). Shared by browser tests in view and renderer packages; test-only, not for production paths.
import type { KeyModes } from "@sigo/terminal-vt/input";
import {
  CELL_WORDS,
  CURSOR,
  INFO,
  STYLE,
  TRACKED_MODES,
  decodeExtras,
  type RowExtras,
  type RowLink,
  type TrackedMode,
} from "@sigo/terminal-vt/layout";
import { frameMode, keyModesFromInfo } from "@sigo/terminal-vt/modes";
import { ScreenRows, createRowStaging, type RowStamp } from "@sigo/terminal-vt/screen";
import type { VtHistory } from "@sigo/terminal-vt/vt";

import type { ExternalTerminalModel, TerminalCell, TerminalModelColors } from "../model.ts";

const XTERM_16 = [
  0x000000, 0xcd0000, 0x00cd00, 0xcdcd00, 0x0000ee, 0xcd00cd, 0x00cdcd, 0xe5e5e5, 0x7f7f7f,
  0xff0000, 0x00ff00, 0xffff00, 0x5c5cff, 0xff00ff, 0x00ffff, 0xffffff,
];

function cubeStep(value: number): number {
  return value === 0 ? 0 : 55 + value * 40;
}

/** Colors 16-255 of the 256-color palette: 6x6x6 color cube plus 24 grayscale steps (xterm standard). */
function extendedColor(index: number): number {
  if (index >= 232) {
    const level = 8 + (index - 232) * 10;
    return (level << 16) | (level << 8) | level;
  }
  const cube = index - 16;
  return (
    (cubeStep(Math.floor(cube / 36)) << 16) |
    (cubeStep(Math.floor(cube / 6) % 6) << 8) |
    cubeStep(cube % 6)
  );
}

const BLANK_CELL: TerminalCell = {
  codepoint: 0,
  fg_r: 0,
  fg_g: 0,
  fg_b: 0,
  bg_r: 0,
  bg_g: 0,
  bg_b: 0,
  flags: 0,
  width: 1,
  hyperlink_id: 0,
  grapheme_len: 0,
};

/** Width in SAB (0 narrow, 1 wide, 2 wide-char trailing cell, 3 end-of-line spacer) -> view width (0 trailing cell, 1 narrow, 2 wide). */
const WIDTHS = [1, 2, 0, 1] as const;

/** Synchronously read history: `count` lines starting from line `start` (0 is oldest). */
export type ReadHistory = (start: number, count: number) => VtHistory;

export class VtScreenModel implements ExternalTerminalModel {
  #reader: ScreenRows;
  /** Frame and grid of the last read; rows written after it are dirty. Rows themselves are read on demand. */
  #stamp: RowStamp | undefined;
  readonly #history: ReadHistory;
  #colors: TerminalModelColors = {};
  readonly #changed = new Set<number>();
  #full = true;
  #cols = 1;
  #rows = 1;
  #info: Uint32Array = new Uint32Array(32);
  readonly #linkIds = new Map<string, number>();
  readonly #links: string[] = [];

  constructor(buffer: SharedArrayBuffer, history: ReadHistory) {
    this.#reader = new ScreenRows(buffer, createRowStaging());
    this.#history = history;
    this.#read();
  }

  /** Screen switched to a new SAB (exceeded capacity): read from the full screen. */
  replace(buffer: SharedArrayBuffer): void {
    this.#reader = new ScreenRows(buffer, createRowStaging());
    this.#stamp = undefined;
    this.#full = true;
    this.#read();
  }

  /** Read the SAB once; no-op while the writer is mid-write (writer and reader share a thread in tests, so this never happens). */
  #read(): void {
    const peek = this.#reader.peekDirty(this.#stamp, 1);
    if (!peek) return;
    this.#stamp = peek.stamp;
    this.#info = peek.info;
    if (peek.cols !== this.#cols || peek.rows !== this.#rows) this.#full = true;
    this.#cols = Math.max(1, peek.cols);
    this.#rows = Math.max(1, peek.rows);
    for (const y of peek.rowIndexes) this.#changed.add(y);
  }

  /** Called after the writer publishes a new frame: read it in. */
  sync(): void {
    this.#read();
  }

  get cols(): number {
    return this.#cols;
  }

  get kittyKeyboardFlags(): number {
    return this.#info[INFO.kitty] ?? 0;
  }

  /** Terminal state needed for key encoding (matching the workbench screen model's keyModes). */
  keyModes(): KeyModes {
    return keyModesFromInfo(this.#info);
  }

  setColors(colors: TerminalModelColors): void {
    this.#colors = colors;
    this.#full = true;
  }

  #rgb(word: number, fallback: number): number {
    const tag = (word >>> 24) & 3;
    if (tag === 2) return word & 0xffffff;
    if (tag !== 1) return fallback;
    const index = word & 0xff;
    if (index < 16) return this.#colors.palette?.[index] ?? XTERM_16[index] ?? 0;
    return extendedColor(index);
  }

  #cells(cells: Uint32Array, cols: number, extras: RowExtras, offset = 0): TerminalCell[] {
    const foreground = this.#colors.foreground ?? 0xd4d4d4;
    const links = this.#rowLinks(extras.links);
    const line: TerminalCell[] = [];
    for (let x = 0; x < cols; x += 1) {
      const base = offset + x * CELL_WORDS;
      const codepoint = cells[base] ?? 0;
      const style = cells[base + 3] ?? 0;
      const hyperlink = links?.[x] ?? 0;
      if (!codepoint && !style && !cells[base + 1] && !cells[base + 2] && !hyperlink) {
        line.push(BLANK_CELL);
        continue;
      }
      const fg = this.#rgb(cells[base + 1] ?? 0, foreground);
      const bg = this.#rgb(cells[base + 2] ?? 0, 0);
      const extra = (style & STYLE.grapheme) !== 0 ? extras.graphemes.get(x) : undefined;
      line.push({
        codepoint,
        fg_r: (fg >> 16) & 0xff,
        fg_g: (fg >> 8) & 0xff,
        fg_b: fg & 0xff,
        bg_r: (bg >> 16) & 0xff,
        bg_g: (bg >> 8) & 0xff,
        bg_b: bg & 0xff,
        flags: style & 0xff,
        width: WIDTHS[(style >>> 8) & 3] ?? 1,
        hyperlink_id: hyperlink,
        grapheme_len: extra ? extra.length + 1 : 0,
      });
    }
    return line;
  }

  #rowLinks(links: readonly RowLink[]): number[] | undefined {
    if (!links.length) return undefined;
    const ids: number[] = [];
    for (const { x, xEnd, uri } of links) {
      let id = this.#linkIds.get(uri);
      if (id === undefined) {
        this.#links.push(uri);
        id = this.#links.length;
        this.#linkIds.set(uri, id);
      }
      for (let col = x; col <= Math.min(xEnd, this.#cols - 1); col += 1) ids[col] = id;
    }
    return ids;
  }

  hyperlinkUri(id: number): string | undefined {
    return this.#links[id - 1];
  }

  /** Row `y` copied from the SAB under the seqlock (no local grid mirror). */
  #row(y: number): { cells: Uint32Array; extras: RowExtras } | undefined {
    const read = this.#reader.readRows([y]);
    if (!read || read.rowIndexes[0] !== y) return undefined;
    return { cells: read.cells(0), extras: read.extras(0) };
  }

  getLine(y: number): TerminalCell[] | null {
    if (y < 0 || y >= this.#rows) return null;
    const row = this.#row(y);
    return row ? this.#cells(row.cells, this.#cols, row.extras) : null;
  }

  getViewport(): TerminalCell[] {
    const cells: TerminalCell[] = [];
    for (let y = 0; y < this.#rows; y += 1) cells.push(...(this.getLine(y) ?? []));
    return cells;
  }

  getCursor(): { x: number; y: number; visible: boolean } {
    const flags = this.#info[INFO.cursorFlags] ?? 0;
    return {
      x: this.#info[INFO.cursorX] ?? 0,
      y: this.#info[INFO.cursorY] ?? 0,
      visible: (flags & CURSOR.visible) !== 0 && (flags & CURSOR.inViewport) !== 0,
    };
  }

  getDimensions(): { cols: number; rows: number } {
    return { cols: this.#cols, rows: this.#rows };
  }

  isRowDirty(y: number): boolean {
    return this.#full || this.#changed.has(y);
  }

  needsFullRedraw(): boolean {
    return this.#full;
  }

  clearDirty(): void {
    this.#full = false;
    this.#changed.clear();
  }

  getGraphemeString(row: number, col: number): string {
    const line = this.#row(row);
    const first = line?.cells[col * CELL_WORDS] ?? 0;
    if (!line || !first) return "";
    return String.fromCodePoint(first, ...(line.extras.graphemes.get(col) ?? []));
  }

  /** Number of history rows (0 on the alternate screen, which has no scrollback). */
  getScrollbackLength(): number {
    return (this.#info[INFO.altScreen] ?? 0) !== 0 ? 0 : (this.#info[INFO.scrollback] ?? 0);
  }

  #historyLine(offset: number): { line: VtHistory; extras: RowExtras } | undefined {
    if (offset < 0 || offset >= this.getScrollbackLength()) return undefined;
    const line = this.#history(offset, 1);
    if (line.rows < 1) return undefined;
    return { line, extras: decodeExtras(line.extras, 0) };
  }

  getScrollbackLine(offset: number): TerminalCell[] | null {
    const found = this.#historyLine(offset);
    if (!found) return null;
    const cells = this.#cells(
      found.line.cells,
      Math.min(found.line.cols, this.#cols),
      found.extras,
    );
    while (cells.length < this.#cols) cells.push(BLANK_CELL);
    return cells;
  }

  getScrollbackGraphemeString(offset: number, col: number): string {
    const found = this.#historyLine(offset);
    const first = found?.line.cells[col * CELL_WORDS] ?? 0;
    if (!found || !first) return "";
    return String.fromCodePoint(first, ...(found.extras.graphemes.get(col) ?? []));
  }

  isAlternateScreen(): boolean {
    return (this.#info[INFO.altScreen] ?? 0) !== 0;
  }

  hasBracketedPaste(): boolean {
    return frameMode(this.#info, 2004);
  }

  getMode(mode: number): boolean {
    return (
      (TRACKED_MODES as readonly number[]).includes(mode) &&
      frameMode(this.#info, mode as TrackedMode)
    );
  }
}
