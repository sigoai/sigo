// Reads terminal state from the screen SAB on the main thread (ADR-0028, SIGO-285) for the terminal
// view's input, pointer, and screen-reader layers. Video frames do not pass through here (the renderer
// reads the same SAB directly); this only reads mode flags, cursor, and visible row text on demand on
// the main thread. No full-grid mirror (ADR-0049 decision 4): each sync only peeks which rows changed,
// and selection, links, search, and accessibility copy the rows they need under the seqlock. Scrollback history is not in the SAB (SIGO-283): history line count is
// read from the SAB, and line contents are fetched paged from the parser worker (HistoryCache, SIGO-287)
// for the view to hand to the renderer during scrollback.
import type { ExternalTerminalModel, TerminalCell, TerminalModelColors } from "@sigo/terminal-view";
import type { KeyModes, MouseModes } from "@sigo/terminal-vt/input";
import {
  CELL_WORDS,
  CURSOR,
  INFO,
  STYLE,
  TRACKED_MODES,
  WIDTH,
  cellWidth,
  type RowExtras,
  type RowLink,
  type TrackedMode,
} from "@sigo/terminal-vt/layout";
import { frameMode, keyModesFromInfo, mouseModesFromInfo } from "@sigo/terminal-vt/modes";
import { ScreenRows, type RowStamp, type ScreenRowsRead } from "@sigo/terminal-vt/screen";
import { RECENT_SCROLLBACK_LINES } from "@sigo/terminal-vt/vt";

import { HistoryCache, type HistoryPage } from "./history-cache.ts";

const XTERM_16 = [
  0x000000, 0xcd0000, 0x00cd00, 0xcdcd00, 0x0000ee, 0xcd00cd, 0x00cdcd, 0xe5e5e5, 0x7f7f7f,
  0xff0000, 0x00ff00, 0xffff00, 0x5c5cff, 0xff00ff, 0x00ffff, 0xffffff,
];

function cubeStep(value: number): number {
  return value === 0 ? 0 : 55 + value * 40;
}

/** 256-color palette entries 16-255: 6x6x6 color cube plus 24-step grayscale (xterm standard). */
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

/** Maximum distinct link targets remembered per model. */
const MAX_LINKS = 4096;

/** SAB cell width (0 narrow, 1 wide, 2 wide-char trailing cell, 3 EOL placeholder) -> view width (0 trailing, 1 narrow, 2 wide). */
const WIDTHS = [1, 2, 0, 1] as const;

export class ScreenModel implements ExternalTerminalModel {
  #reader: ScreenRows;
  /** Frame and grid covered by the last sync (dirty rows after it are reported by the next sync). */
  #stamp: RowStamp | undefined;
  #colors: TerminalModelColors = {};
  #changed = new Set<number>();
  #full = true;
  #cols = 1;
  #rows = 1;
  /** Most recently read info. */
  #lastInfo: Uint32Array = new Uint32Array(32);
  /** OSC 8 link target <-> ID within this model (cell `hyperlink_id`, 1-based); same target reuses the same ID. */
  readonly #linkIds = new Map<string, number>();
  readonly #links: string[] = [];
  #frame = 0;
  /** Number of screen buffer replacements (frame numbers restart from 0 on each new buffer). */
  #buffers = 0;
  readonly #history: HistoryCache;
  #scrollbackTrimmed = false;
  /** Changes (or arrived history pages) observed since the last sync, reported on the next sync. */
  #unreported = false;

  /**
   * @param historyArrived Called after a history page arrives; such changes come from the parser worker's
   * reply, not a SAB frame, so an event-driven follow loop needs this to schedule the next sync.
   */
  constructor(
    buffer: SharedArrayBuffer,
    fetchHistory?: (start: number, count: number) => Promise<HistoryPage>,
    historyArrived?: () => void,
  ) {
    this.#reader = new ScreenRows(buffer);
    this.#history = new HistoryCache({
      fetch: fetchHistory ?? (() => Promise.reject(new Error("No history source available"))),
      arrived: () => {
        this.#unreported = true;
        this.#full = true;
        historyArrived?.();
      },
      trimFrom: RECENT_SCROLLBACK_LINES,
    });
    this.#read();
  }

  /** Replaces the screen SAB (capacity exceeded, rebuilt by parser worker): reads from a full screen and invalidates history cache. */
  replace(buffer: SharedArrayBuffer): void {
    this.#reader = new ScreenRows(buffer);
    this.#stamp = undefined;
    this.#buffers += 1;
    // Frame numbers restart on a new buffer: treat the next read as a new frame and update history length.
    this.#frame = -1;
    this.#full = true;
    this.#scrollbackTrimmed = false;
    this.#history.clear();
    this.#read();
  }

  /**
   * Stamp identifying this frame (buffer index + frame number): search results carry the frame read,
   * so they can be checked against the current frame before applying (SIGO-287).
   */
  screenStamp(): { readonly buffer: number; readonly frame: number } {
    return { buffer: this.#buffers, frame: this.#frame };
  }

  /** Catches up with the SAB without reporting changes (saved for the next sync); used before mapping coordinates from elsewhere onto the current screen. */
  catchUp(): void {
    this.#read();
  }

  /**
   * Reads the SAB once and returns whether anything changed since the last call (new rows, size, cursor,
   * or arrived history pages). Reading mode flags or cursor also reads the SAB; any changes seen there
   * are buffered and reported here so the per-frame render loop never misses a refresh.
   */
  sync(): boolean {
    this.#read();
    const changed = this.#unreported;
    this.#unreported = false;
    return changed;
  }

  /** Reads the SAB header once (dirty row indexes only, no cells); no-ops while the writer is active and tries again on the next call. */
  #read(): void {
    const snapshot = this.#reader.peekDirty(this.#stamp);
    if (!snapshot) return;
    this.#stamp = snapshot.stamp;
    const advanced = snapshot.frame !== this.#frame;
    this.#frame = snapshot.frame;
    this.#lastInfo = snapshot.info;
    const resized = snapshot.cols !== this.#cols || snapshot.rows !== this.#rows;
    this.#cols = Math.max(1, snapshot.cols);
    this.#rows = Math.max(1, snapshot.rows);
    if (resized) this.#full = true;
    const changedRows = snapshot.rowIndexes;
    for (const y of changedRows) this.#changed.add(y);
    const nextTrimmed = snapshot.info[INFO.scrollbackTrimmed] === 1;
    const trimmedChanged = nextTrimmed !== this.#scrollbackTrimmed;
    this.#scrollbackTrimmed = nextTrimmed;
    if (advanced && !snapshot.info[INFO.altScreen])
      this.#history.observe(
        snapshot.info[INFO.scrollback] ?? 0,
        this.#cols,
        changedRows.length > 0,
        this.#scrollbackTrimmed,
      );
    if (resized || trimmedChanged || changedRows.length > 0) this.#unreported = true;
  }

  /** Copies one screen row from the current SAB (undefined outside the grid or while the writer holds the lock). */
  #row(y: number): ScreenRowsRead | undefined {
    const read = this.#reader.readRows([y]);
    return read?.rowIndexes.length ? read : undefined;
  }

  get cols(): number {
    return this.#cols;
  }

  /** Reads the SAB once (recording dirty rows so nothing is lost), then returns the info slot for key encoding. */
  #info(slot: number): number {
    this.#read();
    return this.#lastInfo[slot] ?? 0;
  }

  get kittyKeyboardFlags(): number {
    return this.#info(INFO.kitty);
  }

  /** Terminal state for key encoding (reads the SAB once so all fields come from the same frame). */
  keyModes(): KeyModes {
    this.#read();
    return keyModesFromInfo(this.#lastInfo);
  }

  /** Mouse reporting modes and formats (reads the SAB once). */
  mouseModes(): MouseModes {
    this.#read();
    return mouseModesFromInfo(this.#lastInfo, this.#cols, this.#rows);
  }

  #mode(mode: TrackedMode): boolean {
    this.#read();
    return frameMode(this.#lastInfo, mode);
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

  /** Converts packed cells for one row into view cells (colors resolved from theme). */
  #cells(cells: Uint32Array, cols: number, extras: RowExtras) {
    const { graphemes } = extras;
    const foreground = this.#colors.foreground ?? 0xd4d4d4;
    const links = this.#rowLinks(extras.links);
    const line: TerminalCell[] = [];
    for (let x = 0; x < cols; x += 1) {
      const base = x * CELL_WORDS;
      const codepoint = cells[base] ?? 0;
      const style = cells[base + 3] ?? 0;
      const hyperlink = links?.[x] ?? 0;
      if (!codepoint && !style && !cells[base + 1] && !cells[base + 2] && !hyperlink) {
        line.push(BLANK_CELL);
        continue;
      }
      const fg = this.#rgb(cells[base + 1] ?? 0, foreground);
      const bg = this.#rgb(cells[base + 2] ?? 0, 0);
      const extra = (style & STYLE.grapheme) !== 0 ? graphemes.get(x) : undefined;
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

  /** Per-column hyperlink IDs for this row (row extras kind 2 records cover x..xEnd); undefined when none exist. */
  #rowLinks(links: readonly RowLink[]): number[] | undefined {
    if (!links.length) return undefined;
    const ids: number[] = [];
    for (const { x, xEnd, uri } of links) {
      let id = this.#linkIds.get(uri);
      if (id === undefined && this.#links.length >= MAX_LINKS) {
        // Terminal output is untrusted: reset numbering if too many link targets accumulate to bound table size (old IDs refresh on next row fetch).
        this.#links.length = 0;
        this.#linkIds.clear();
      }
      if (id === undefined) {
        this.#links.push(uri);
        id = this.#links.length;
        this.#linkIds.set(uri, id);
      }
      for (let col = x; col <= Math.min(xEnd, this.#cols - 1); col += 1) ids[col] = id;
    }
    return ids;
  }

  /** OSC 8 link target for cell `hyperlink_id` (the view opens it and enforces protocol allowlists). */
  hyperlinkUri(id: number): string | undefined {
    return this.#links[id - 1];
  }

  fileRow(row: number) {
    const scrollback = this.getScrollbackLength();
    if (row < 0 || row >= this.#rows + scrollback) return undefined;
    const line = row < scrollback ? this.#history.line(row) : undefined;
    const y = row - scrollback;
    const screenRow = y < 0 ? undefined : this.#row(y);
    const extras = y < 0 ? line?.extras : screenRow?.extras(0);
    if (!extras) return undefined;
    const cells = y < 0 ? line?.cells : screenRow?.cells(0);
    const cols = Math.min(line?.cols ?? this.#cols, this.#cols);
    const lastWidth = cellWidth(cells?.[(cols - 1) * CELL_WORDS + 3] ?? 0);
    return {
      wrapped: extras.wrapped,
      truncated: extras.truncated,
      columns: lastWidth === WIDTH.spacerHead ? cols - 1 : cols,
      directories: extras.directories,
    };
  }

  getLine(y: number): TerminalCell[] | null {
    if (y < 0 || y >= this.#rows) return null;
    const read = this.#row(y);
    if (!read) return null;
    return this.#cells(read.cells(0), Math.min(read.cols, this.#cols), read.extras(0));
  }

  /** Text for each screen row (trailing whitespace trimmed). */
  screenText(): string[] {
    this.#read();
    const read = this.#reader.readAll();
    return read ? read.rowIndexes.map((_, index) => read.text(index)) : [];
  }

  getViewport(): TerminalCell[] {
    const read = this.#reader.readAll();
    if (!read) return [];
    const cells: TerminalCell[] = [];
    const cols = Math.min(read.cols, this.#cols);
    for (let index = 0; index < Math.min(read.rowIndexes.length, this.#rows); index += 1)
      cells.push(...this.#cells(read.cells(index), cols, read.extras(index)));
    return cells;
  }

  getCursor(): { x: number; y: number; visible: boolean } {
    const flags = this.#info(INFO.cursorFlags);
    return {
      x: this.#info(INFO.cursorX),
      y: this.#info(INFO.cursorY),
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
    const read = this.#row(row);
    const first = read?.cells(0)[col * CELL_WORDS] ?? 0;
    if (!read || !first) return "";
    const extra = read.extras(0).graphemes.get(col) ?? [];
    return String.fromCodePoint(first, ...extra);
  }

  /** Scrollback line count (0 on the alternate screen, which has no scrollback). */
  getScrollbackLength(): number {
    return this.#lastInfo[INFO.altScreen] ? 0 : this.#history.length;
  }

  /** Scrollback row at `offset` (0 is oldest); returns blank cells while fetching and triggers a full redraw on arrival. */
  getScrollbackLine(offset: number): TerminalCell[] | null {
    if (offset < 0 || offset >= this.getScrollbackLength()) return null;
    const line = this.#history.line(offset);
    if (!line) return Array.from({ length: this.#cols }, () => BLANK_CELL);
    const cells = this.#cells(line.cells, Math.min(line.cols, this.#cols), line.extras);
    while (cells.length < this.#cols) cells.push(BLANK_CELL);
    return cells;
  }

  getScrollbackGraphemeString(offset: number, col: number): string {
    const line = this.#history.line(offset);
    const first = line?.cells[col * CELL_WORDS] ?? 0;
    if (!line || !first) return "";
    return String.fromCodePoint(first, ...(line.extras.graphemes.get(col) ?? []));
  }

  isAlternateScreen(): boolean {
    return this.#info(INFO.altScreen) !== 0;
  }

  hasBracketedPaste(): boolean {
    return this.#mode(2004);
  }

  getMode(mode: number): boolean {
    return (TRACKED_MODES as readonly number[]).includes(mode) && this.#mode(mode as TrackedMode);
  }

  // History row interface for the unified scroll viewport (SIGO-195): local history only appends at the end, so view row index equals sequence number.
  sequenceOfRow(row: number): number {
    return row;
  }

  rowOfSequence(sequence: number): number {
    return sequence;
  }

  /** Text of scrollback row `offset`; returns undefined and triggers a fetch if not yet loaded. */
  scrollbackText(offset: number): string | undefined {
    if (offset < 0 || offset >= this.getScrollbackLength()) return undefined;
    return this.#history.text(offset);
  }

  findCachedHistoryRow(fragment: string): number | undefined {
    return this.isAlternateScreen() ? undefined : this.#history.findCached(fragment);
  }

  /** Whether local scrollback evicted older lines due to either line or byte retention limits. */
  isHistoryTrimmed(): boolean {
    return (
      !this.isAlternateScreen() &&
      (this.#scrollbackTrimmed || this.#history.length >= RECENT_SCROLLBACK_LINES)
    );
  }
}
