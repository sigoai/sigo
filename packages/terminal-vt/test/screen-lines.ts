// Test helper: follows one screen SAB through `ScreenRows` dirty-row reads and keeps only row text (ADR-0047 decision 4).
import { ScreenRows, createRowStaging, type RowStamp } from "../src/screen.ts";

/** Header state of one consistent read plus the rows it copied (rows rewritten since the previous read). */
export interface ScreenLinesRead {
  readonly frame: number;
  readonly cols: number;
  readonly rows: number;
  readonly info: Uint32Array;
  readonly title: string;
  readonly changedRows: readonly number[];
  readonly placements: Uint32Array;
}

export class ScreenLines {
  readonly buffer: SharedArrayBuffer;
  readonly #rows: ScreenRows;
  #stamp: RowStamp | undefined;
  #lines: string[] = [];

  constructor(buffer: SharedArrayBuffer) {
    this.buffer = buffer;
    this.#rows = new ScreenRows(buffer, createRowStaging());
  }

  /** One read attempt; undefined when the writer holds or overwrote the lock (tests drive the writer on the same thread). */
  read(): ScreenLinesRead | undefined {
    const read = this.#rows.readDirty(this.#stamp, 1);
    if (!read) return undefined;
    if (read.cols !== this.#stamp?.cols || read.rows !== this.#stamp.rows)
      this.#lines = Array.from({ length: read.rows }, () => "");
    read.rowIndexes.forEach((y, index) => {
      this.#lines[y] = read.text(index);
    });
    this.#stamp = read.stamp;
    return {
      frame: read.frame,
      cols: read.cols,
      rows: read.rows,
      info: read.info,
      title: read.title,
      changedRows: read.rowIndexes,
      placements: read.placements,
    };
  }

  /** Text of every row as of the last read (trailing whitespace trimmed). */
  lines(): string[] {
    return [...this.#lines];
  }
}
