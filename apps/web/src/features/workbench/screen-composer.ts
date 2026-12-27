import { CELL_WORDS, CURSOR, EXTRA_WORDS, INFO } from "@sigo/terminal-engine/layout";
import type { ScreenUpdate, VtTerminal } from "@sigo/terminal-engine/parser";

import type { TerminalScreen, TerminalWindow } from "./terminal-port.ts";

/** The window as the Worker counts lines: 0 is the oldest one kept. */
type ComposedScreen = Omit<TerminalScreen, "first" | "numbering" | "output" | "images">;
type ScreenSource = Pick<VtTerminal, "takeScreen" | "history">;

/** Builds the page's window over history and screen, sending only changed rows where it can. */
export class ScreenComposer {
  /** The window's place on the screen when it last held screen rows only. */
  #sent: string | undefined;
  readonly #used = new UsedRows();
  /** Someone else may have taken the screen's change marks. */
  #marksLost = false;

  /** Send every row next time. */
  reset(): void {
    this.#sent = undefined;
    this.#marksLost = true;
  }

  take(source: ScreenSource, window: TerminalWindow): ComposedScreen {
    const changes = source.takeScreen(this.#marksLost);
    this.#marksLost = false;
    const cols = changes.info[INFO.cols] ?? 0;
    const screenRows = changes.info[INFO.rows] ?? 0;
    const scrollback = changes.info[INFO.scrollback] ?? 0;
    // A program may have more rows than the window holds and use only the first ones. The empty rows
    // below them are then not output to follow.
    const used = Math.max(this.#used.count(source, changes), Math.min(window.rows, screenRows));
    const total = scrollback + used;
    const rows = Math.max(1, Math.min(window.rows, total));
    const latest = total - rows;
    const top = window.top === "latest" ? latest : Math.min(window.top, latest);
    // The screen row at the top of the window; negative while the window shows history.
    const offset = top - scrollback;
    const place = offset < 0 ? undefined : `${cols}x${screenRows}:${offset}+${rows}`;
    const update =
      place !== undefined && place === this.#sent
        ? shiftRows(changes, offset, rows)
        : allRows(source, { top, offset, rows });
    this.#sent = place;
    return { update, top, total, trimmed: changes.info[INFO.scrollbackTrimmed] === 1 };
  }
}

/** Counts the screen rows down to the last one with something in it, the cursor's row included. */
class UsedRows {
  #cols = 0;
  #blank: boolean[] = [];

  count(source: ScreenSource, changes: ScreenUpdate): number {
    const cols = changes.info[INFO.cols] ?? 0;
    const rows = changes.info[INFO.rows] ?? 0;
    const resized = cols !== this.#cols || rows !== this.#blank.length;
    if (resized) {
      this.#cols = cols;
      this.#blank = Array<boolean>(rows).fill(true);
    }
    const { rows: changed, cells } = resized ? source.takeScreen(true) : changes;
    const width = cols * CELL_WORDS;
    for (const [at, row] of changed.entries())
      this.#blank[row] = isBlank(cells.subarray(at * width, (at + 1) * width));
    const cursorRow = changes.info[INFO.cursorY] ?? 0;
    return Math.max(this.#blank.lastIndexOf(false), cursorRow) + 1;
  }
}

/** Only spaces, without a color or a style that would show. */
function isBlank(row: Uint32Array): boolean {
  for (let at = 0; at < row.length; at += CELL_WORDS) {
    const codepoint = row[at];
    if (codepoint !== 0 && codepoint !== 0x20) return false;
    if (row[at + 2] !== 0 || row[at + 3] !== 0) return false;
  }
  return true;
}

/** The changed screen rows inside the window, renumbered from its top. */
function shiftRows(changes: ScreenUpdate, offset: number, count: number): ScreenUpdate {
  const info = windowInfo(changes.info, offset, count);
  const width = (changes.info[INFO.cols] ?? 0) * CELL_WORDS;
  // Rows are in ascending order, so the ones inside the window are contiguous.
  const start = changes.rows.findIndex((row) => row >= offset);
  if (start === -1) return { info, ...emptyRows() };
  const past = changes.rows.findIndex((row) => row >= offset + count);
  const end = past === -1 ? changes.rows.length : past;
  return {
    info,
    rows: changes.rows.slice(start, end).map((row) => row - offset),
    cells: changes.cells.slice(start * width, end * width),
    extras: changes.extras.slice(start * EXTRA_WORDS, end * EXTRA_WORDS),
  };
}

function emptyRows() {
  return { rows: new Uint16Array(0), cells: new Uint32Array(0), extras: new Uint32Array(0) };
}

function allRows(
  source: ScreenSource,
  { top, offset, rows }: { top: number; offset: number; rows: number },
): ScreenUpdate {
  // Reading history drops the screen's change marks, so the full screen comes first.
  const screen = source.takeScreen(true);
  const width = (screen.info[INFO.cols] ?? 0) * CELL_WORDS;
  const cells = new Uint32Array(rows * width);
  const extras = new Uint32Array(rows * EXTRA_WORDS);
  const historyRows = Math.min(rows, Math.max(0, -offset));
  if (historyRows > 0) {
    const history = source.history(top, historyRows);
    const historyWidth = history.cols * CELL_WORDS;
    for (let row = 0; row < history.rows; row += 1)
      cells.set(
        history.cells.subarray(
          row * historyWidth,
          row * historyWidth + Math.min(width, historyWidth),
        ),
        row * width,
      );
    extras.set(history.extras);
  }
  const first = Math.max(0, offset);
  const last = first + rows - historyRows;
  cells.set(screen.cells.subarray(first * width, last * width), historyRows * width);
  extras.set(
    screen.extras.subarray(first * EXTRA_WORDS, last * EXTRA_WORDS),
    historyRows * EXTRA_WORDS,
  );
  return {
    info: windowInfo(screen.info, offset, rows),
    rows: Uint16Array.from({ length: rows }, (_, row) => row),
    cells,
    extras,
  };
}

/** The screen's header as the window sees it: its own height, and the cursor only when inside. */
function windowInfo(source: Uint32Array, offset: number, rows: number): Uint32Array<ArrayBuffer> {
  const info = Uint32Array.from(source);
  const cursorY = (info[INFO.cursorY] ?? 0) - offset;
  info[INFO.rows] = rows;
  if (cursorY >= 0 && cursorY < rows) info[INFO.cursorY] = cursorY;
  else {
    info[INFO.cursorY] = 0;
    info[INFO.cursorFlags] = (info[INFO.cursorFlags] ?? 0) & ~(CURSOR.inViewport | CURSOR.visible);
  }
  return info;
}
