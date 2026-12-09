// One SharedArrayBuffer per terminal: parser worker writes, renderer reads (ADR-0028). React-free, Atomics-only.
//
// Layout (Int32 / Uint32 words):
//   [0, HEADER_WORDS)            Header: magic, sequence lock, frame number, capacity, info (cursor / mode bits / kitty flags / scrollback lines), title length
//   [TITLE_BASE, +TITLE_WORDS)   Title UTF-8 (up to TITLE_BYTES bytes)
//   [rowFrames, +capRows)        Frame number when each row was last written (row dirty state: > reader's last seen frame means dirty)
//   [cells, +capRows*capCols*4)  Cells with stride capCols; format in layout.ts
//   [extras, +capRows*EXTRA_WORDS) Row extras (multi-codepoint graphemes, hyperlinks)
//   [placements, +MAX_PLACEMENTS*PLACEMENT_WORDS) Kitty image placements of the published frame (SIGO-304; count in HEADER.placements)
//
// Consistency uses a seqlock: writer increments SEQ to odd before writing and to even after; reader only keeps data copied
// between two matching even reads, otherwise drops the frame and re-reads next frame. Row frame numbers only increase,
// and the reader never clears dirty bits, so updates are never lost. Placements are written whole under the same lock, so they always
// match the rows of the frame they were read with (images move with the text on the same frame).

import {
  CELL_WORDS,
  EXTRA_USED_MASK,
  EXTRA_WORDS,
  INFO,
  INFO_WORDS,
  MAX_PLACEMENTS,
  PLACEMENT_WORDS,
  decodeExtras,
  rowText,
  type RowExtras,
} from "./layout.ts";

export { EXTRA_USED_MASK };

export const SCREEN_MAGIC = 0x5347_5632; // 'SGV2'
export const HEADER_WORDS = 64;
export const TITLE_BYTES = 1024;
const TITLE_WORDS = TITLE_BYTES / 4;
const TITLE_BASE = HEADER_WORDS;

/** Header slots. */
export const HEADER = {
  magic: 0,
  seq: 1,
  frame: 2,
  capCols: 3,
  capRows: 4,
  titleLength: 5,
  /** Number of kitty placements in the placements region. */
  placements: 6,
  /** Cumulative output bytes fed to this terminal's VT (u32, wraps; ADR-0047 decision 6 output clock throughput). */
  bytes: 7,
  /** info starts here, length INFO_WORDS (slots defined by INFO in layout.ts). */
  info: 8,
} as const;

interface Regions {
  readonly rowFrames: number;
  readonly cells: number;
  readonly extras: number;
  readonly placements: number;
  readonly words: number;
}

function regions(capCols: number, capRows: number): Regions {
  const rowFrames = TITLE_BASE + TITLE_WORDS;
  const cells = rowFrames + capRows;
  const extras = cells + capRows * capCols * CELL_WORDS;
  const placements = extras + capRows * EXTRA_WORDS;
  return {
    rowFrames,
    cells,
    extras,
    placements,
    words: placements + MAX_PLACEMENTS * PLACEMENT_WORDS,
  };
}

/** Byte length of a screen buffer that can hold `cols * rows`. */
export function screenBytes(capCols: number, capRows: number): number {
  return regions(capCols, capRows).words * 4;
}

const encoder = new TextEncoder();
const NO_PLACEMENTS = new Uint32Array(0);
const decoder = new TextDecoder();

/** Subset of a screen capture needed by the writer (same shape as VtFrame without depending on the wasm wrapper). */
export interface PackedFrame {
  readonly cols: number;
  readonly rows: number;
  readonly info: Uint32Array;
  readonly cells: Uint32Array;
  readonly extras: Uint32Array;
  readonly dirty: Uint8Array;
  /** Packed kitty placements (whole set, layout.ts `PLACEMENT`); length is a multiple of PLACEMENT_WORDS. Absent means none. */
  readonly placements?: Uint32Array | undefined;
}

/** Parser worker side: writes captured screen state into the SAB. */
export class ScreenWriter {
  readonly buffer: SharedArrayBuffer;
  readonly capCols: number;
  readonly capRows: number;
  readonly #words: Uint32Array;
  readonly #seq: Int32Array;
  readonly #regions: Regions;
  #title = "";

  constructor(capCols: number, capRows: number) {
    this.capCols = Math.max(1, capCols);
    this.capRows = Math.max(1, capRows);
    this.#regions = regions(this.capCols, this.capRows);
    this.buffer = new SharedArrayBuffer(this.#regions.words * 4);
    this.#words = new Uint32Array(this.buffer);
    this.#seq = new Int32Array(this.buffer);
    this.#words[HEADER.magic] = SCREEN_MAGIC;
    this.#words[HEADER.capCols] = this.capCols;
    this.#words[HEADER.capRows] = this.capRows;
  }

  fits(cols: number, rows: number): boolean {
    return cols <= this.capCols && rows <= this.capRows;
  }

  /** Most recently published frame number (0 if never published). */
  get frame(): number {
    return this.#words[HEADER.frame] ?? 0;
  }

  /** Count `count` output bytes fed to the VT (read by the presentation output clock to detect floods). */
  countBytes(count: number): void {
    Atomics.add(this.#seq, HEADER.bytes, count | 0);
  }

  /** Scrollback line count at the most recent publish. */
  get scrollback(): number {
    return this.#words[HEADER.info + INFO.scrollback] ?? 0;
  }

  /** Write one capture: dirty rows, info, and title. Returns the new frame number. */
  publish(frame: PackedFrame, title: string): number {
    if (!this.fits(frame.cols, frame.rows))
      throw new Error("Screen exceeds SAB capacity; allocate a larger buffer first.");
    const words = this.#words;
    const { rowFrames, cells, extras, placements } = this.#regions;
    Atomics.add(this.#seq, HEADER.seq, 1);
    const next = (words[HEADER.frame] ?? 0) + 1;
    const rowWords = frame.cols * CELL_WORDS;
    for (let y = 0; y < frame.rows; y += 1) {
      if (frame.dirty[y] !== 1) continue;
      words.set(
        frame.cells.subarray(y * rowWords, (y + 1) * rowWords),
        cells + y * this.capCols * CELL_WORDS,
      );
      words.set(
        frame.extras.subarray(y * EXTRA_WORDS, (y + 1) * EXTRA_WORDS),
        extras + y * EXTRA_WORDS,
      );
      words[rowFrames + y] = next;
    }
    words.set(frame.info.subarray(0, INFO_WORDS), HEADER.info);
    const packed = frame.placements ?? NO_PLACEMENTS;
    const placed = Math.min(Math.floor(packed.length / PLACEMENT_WORDS), MAX_PLACEMENTS);
    words.set(packed.subarray(0, placed * PLACEMENT_WORDS), placements);
    words[HEADER.placements] = placed;
    if (title !== this.#title) {
      this.#title = title;
      const bytes = encoder.encode(title).subarray(0, TITLE_BYTES);
      new Uint8Array(this.buffer, TITLE_BASE * 4, TITLE_BYTES).set(bytes);
      words[HEADER.titleLength] = bytes.byteLength;
    }
    Atomics.store(this.#seq, HEADER.frame, next);
    Atomics.add(this.#seq, HEADER.seq, 1);
    // Wake readers awaiting the frame number with `Atomics.waitAsync` (render worker, SIGO-285) without polling.
    Atomics.notify(this.#seq, HEADER.frame);
    return next;
  }
}

/** Consistent snapshot copied by a reader. `changedRows` lists rows rewritten since the last read. */
export interface ScreenSnapshot {
  readonly frame: number;
  readonly cols: number;
  readonly rows: number;
  readonly info: Uint32Array;
  readonly title: string;
  readonly changedRows: readonly number[];
  /** Kitty placements of this frame (copied; count x PLACEMENT_WORDS u32s, layout.ts `PLACEMENT`). */
  readonly placements: Uint32Array;
}

/**
 * Renderer side: holds a local copy and `read()` only copies rows whose frame number changed. Returns undefined if
 * the writer is mid-write or overwrote during the read, so the caller retries next frame. Local row stride is cols (not capCols).
 */
export class ScreenReader {
  readonly buffer: SharedArrayBuffer;
  readonly #words: Uint32Array;
  readonly #seq: Int32Array;
  readonly #regions: Regions;
  readonly #capCols: number;
  readonly #capRows: number;
  #seen = 0;
  #cols = 0;
  #rows = 0;
  #cells: Uint32Array;
  #extras: Uint32Array;
  readonly #info = new Uint32Array(INFO_WORDS);
  #title = "";

  constructor(buffer: SharedArrayBuffer) {
    this.buffer = buffer;
    this.#words = new Uint32Array(buffer);
    this.#seq = new Int32Array(buffer);
    if (this.#words[HEADER.magic] !== SCREEN_MAGIC)
      throw new Error("Not a terminal screen buffer.");
    this.#capCols = this.#words[HEADER.capCols] ?? 1;
    this.#capRows = this.#words[HEADER.capRows] ?? 1;
    this.#regions = regions(this.#capCols, this.#capRows);
    if (buffer.byteLength < this.#regions.words * 4)
      throw new Error("Screen buffer byte length does not match capacity.");
    this.#cells = new Uint32Array(this.#capCols * this.#capRows * CELL_WORDS);
    this.#extras = new Uint32Array(this.#capRows * EXTRA_WORDS);
  }

  read(): ScreenSnapshot | undefined {
    const before = Atomics.load(this.#seq, HEADER.seq);
    if ((before & 1) !== 0) return undefined;
    const words = this.#words;
    const frame = words[HEADER.frame] ?? 0;
    const info = words.slice(HEADER.info, HEADER.info + INFO_WORDS);
    const cols = Math.min(info[INFO.cols] ?? 0, this.#capCols);
    const rows = Math.min(info[INFO.rows] ?? 0, this.#capRows);
    const resized = cols !== this.#cols || rows !== this.#rows;
    const { rowFrames, cells, extras, placements } = this.#regions;
    const changed: number[] = [];
    const nextCells = resized ? new Uint32Array(this.#cells.length) : this.#cells;
    const nextExtras = resized ? new Uint32Array(this.#extras.length) : this.#extras;
    for (let y = 0; y < rows; y += 1) {
      if (!resized && (words[rowFrames + y] ?? 0) <= this.#seen) continue;
      const from = cells + y * this.#capCols * CELL_WORDS;
      nextCells.set(words.subarray(from, from + cols * CELL_WORDS), y * cols * CELL_WORDS);
      nextExtras.set(
        words.subarray(extras + y * EXTRA_WORDS, extras + (y + 1) * EXTRA_WORDS),
        y * EXTRA_WORDS,
      );
      changed.push(y);
    }
    const placed = Math.min(words[HEADER.placements] ?? 0, MAX_PLACEMENTS);
    const placementWords = words.slice(placements, placements + placed * PLACEMENT_WORDS);
    const titleLength = Math.min(words[HEADER.titleLength] ?? 0, TITLE_BYTES);
    const title = decoder.decode(new Uint8Array(this.buffer, TITLE_BASE * 4, titleLength).slice());
    if (Atomics.load(this.#seq, HEADER.seq) !== before) return undefined;
    this.#cells = nextCells;
    this.#extras = nextExtras;
    this.#cols = cols;
    this.#rows = rows;
    this.#seen = frame;
    this.#info.set(info);
    this.#title = title;
    return {
      frame,
      cols,
      rows,
      info: this.#info,
      title,
      changedRows: changed,
      placements: placementWords,
    };
  }

  /** Row `y` cells in the local copy (cols * 4 u32s). */
  rowCells(y: number): Uint32Array {
    return this.#cells.subarray(y * this.#cols * CELL_WORDS, (y + 1) * this.#cols * CELL_WORDS);
  }

  /** Raw extra words for row `y` in the local copy (EXTRA_WORDS u32s; decoded per row by the renderer). */
  rowExtraWords(y: number): Uint32Array {
    return this.#extras.subarray(y * EXTRA_WORDS, (y + 1) * EXTRA_WORDS);
  }

  rowExtras(y: number): RowExtras {
    return decodeExtras(this.#extras, y * EXTRA_WORDS);
  }

  /** Text of the local copy, one string per row (for copy, screen reads, and tests). */
  lines(): string[] {
    const lines: string[] = [];
    for (let y = 0; y < this.#rows; y += 1)
      lines.push(rowText(this.#cells, this.#cols, this.rowExtras(y), y * this.#cols * CELL_WORDS));
    return lines;
  }

  get title(): string {
    return this.#title;
  }
}

/**
 * Growable staging slice that seqlock row reads copy into (ADR-0047 decision 4). Sized for the rows of one read, never for a whole
 * grid mirror; one staging is shared by every {@link ScreenRows} that does not bring its own, so rows returned by a read stay valid
 * only until the next read through the same staging.
 */
export class RowStaging {
  #cells = new Uint32Array(0);
  #extras = new Uint32Array(0);
  #title = new Uint8Array(TITLE_BYTES);

  /** Current cell capacity in u32 words (for diagnostics and tests). */
  get cellWords(): number {
    return this.#cells.length;
  }

  /** Ensure room for `rows` rows of `cols` cells; returns the cell and extra arrays (possibly reallocated). */
  reserve(rows: number, cols: number): { cells: Uint32Array; extras: Uint32Array } {
    const cellWords = rows * cols * CELL_WORDS;
    if (this.#cells.length < cellWords)
      this.#cells = new Uint32Array(Math.max(cellWords, this.#cells.length * 2));
    const extraWords = rows * EXTRA_WORDS;
    if (this.#extras.length < extraWords)
      this.#extras = new Uint32Array(Math.max(extraWords, this.#extras.length * 2));
    return { cells: this.#cells, extras: this.#extras };
  }

  get title(): Uint8Array {
    return this.#title;
  }
}

/** Create an independent staging slice (for callers whose reads must outlive another pane's next read). */
export function createRowStaging(): RowStaging {
  return new RowStaging();
}

const sharedStaging = new RowStaging();

/** Frame and grid a dirty-row read covered; pass it to the next {@link ScreenRows.readDirty} call. */
export interface RowStamp {
  readonly frame: number;
  readonly cols: number;
  readonly rows: number;
}

/** One consistent read: header state of a single published frame plus the rows copied into staging. */
export interface ScreenRowsRead {
  readonly frame: number;
  readonly cols: number;
  readonly rows: number;
  /** Info words of the frame (own copy, INFO_WORDS u32s; slots in layout.ts `INFO`). */
  readonly info: Uint32Array;
  readonly title: string;
  /** Kitty placements of the frame (own copy; count x PLACEMENT_WORDS u32s). */
  readonly placements: Uint32Array;
  /** Screen rows copied by this read, in copy order; the methods below take an index into this list. */
  readonly rowIndexes: readonly number[];
  readonly stamp: RowStamp;
  /** Cells of the `index`-th copied row (cols * CELL_WORDS u32s), a view into staging. */
  cells(index: number): Uint32Array;
  /** Raw extra words of the `index`-th copied row (EXTRA_WORDS u32s), a view into staging. */
  extraWords(index: number): Uint32Array;
  extras(index: number): RowExtras;
  /** Text of the `index`-th copied row (trailing whitespace trimmed). */
  text(index: number): string;
}

/** Header state and dirty row indexes of one consistent frame, without copying any cells (for models that read rows on demand). */
export type ScreenRowsPeek = Pick<
  ScreenRowsRead,
  "frame" | "cols" | "rows" | "info" | "title" | "rowIndexes" | "stamp"
>;

/** Default attempts before a read gives up for this round (the writer kept the lock or overwrote mid-read). */
export const ROW_READ_ATTEMPTS = 3;

/**
 * Zero-mirror reader of one screen SAB (ADR-0047 decision 4): copies only the requested or dirty rows under the seqlock into a staging
 * slice and keeps no per-pane cell or extras arrays. A read retries when the writer interferes and returns undefined once its attempts
 * are spent, so callers never see rows from two different frames.
 */
export class ScreenRows {
  readonly buffer: SharedArrayBuffer;
  readonly capCols: number;
  readonly capRows: number;
  readonly #words: Uint32Array;
  readonly #seq: Int32Array;
  readonly #regions: Regions;
  readonly #staging: RowStaging;

  constructor(buffer: SharedArrayBuffer, staging: RowStaging = sharedStaging) {
    this.buffer = buffer;
    this.#words = new Uint32Array(buffer);
    this.#seq = new Int32Array(buffer);
    if (this.#words[HEADER.magic] !== SCREEN_MAGIC)
      throw new Error("Not a terminal screen buffer.");
    this.capCols = this.#words[HEADER.capCols] ?? 1;
    this.capRows = this.#words[HEADER.capRows] ?? 1;
    this.#regions = regions(this.capCols, this.capRows);
    if (buffer.byteLength < this.#regions.words * 4)
      throw new Error("Screen buffer byte length does not match capacity.");
    this.#staging = staging;
  }

  /** Most recently published frame number (atomic; cheap check before reading). */
  get frame(): number {
    return Atomics.load(this.#seq, HEADER.frame);
  }

  /** Cumulative output bytes counted by the writer (u32, wraps). */
  get bytes(): number {
    return Atomics.load(this.#seq, HEADER.bytes) >>> 0;
  }

  /** Rows written after `since` (every row when `since` is omitted or the grid size changed). */
  readDirty(since?: RowStamp, attempts: number = ROW_READ_ATTEMPTS): ScreenRowsRead | undefined {
    return this.#read((words, cols, rows) => {
      const all = !since || since.cols !== cols || since.rows !== rows;
      const picked: number[] = [];
      for (let y = 0; y < rows; y += 1)
        if (all || (words[this.#regions.rowFrames + y] ?? 0) > since.frame) picked.push(y);
      return picked;
    }, attempts);
  }

  /** The listed rows (rows outside the current grid are skipped), e.g. for selection, links, search, or accessibility. */
  readRows(
    rows: readonly number[],
    attempts: number = ROW_READ_ATTEMPTS,
  ): ScreenRowsRead | undefined {
    return this.#read(
      (_words, _cols, height) => rows.filter((y) => y >= 0 && y < height),
      attempts,
    );
  }

  /** Like {@link readDirty} but copies no rows: only which rows changed, with the frame's header (ADR-0047 decision 4). */
  peekDirty(since?: RowStamp, attempts: number = ROW_READ_ATTEMPTS): ScreenRowsPeek | undefined {
    for (let attempt = 0; attempt < Math.max(1, attempts); attempt += 1) {
      const peek = this.#peek(since);
      if (peek) return peek;
    }
    return undefined;
  }

  #peek(since: RowStamp | undefined): ScreenRowsPeek | undefined {
    const before = Atomics.load(this.#seq, HEADER.seq);
    if ((before & 1) !== 0) return undefined;
    const words = this.#words;
    const frame = words[HEADER.frame] ?? 0;
    const info = words.slice(HEADER.info, HEADER.info + INFO_WORDS);
    const cols = Math.min(info[INFO.cols] ?? 0, this.capCols);
    const rows = Math.min(info[INFO.rows] ?? 0, this.capRows);
    const all = !since || since.cols !== cols || since.rows !== rows;
    const picked: number[] = [];
    for (let y = 0; y < rows; y += 1)
      if (all || (words[this.#regions.rowFrames + y] ?? 0) > since.frame) picked.push(y);
    const titleLength = Math.min(words[HEADER.titleLength] ?? 0, TITLE_BYTES);
    const titleBytes = this.#staging.title;
    titleBytes.set(new Uint8Array(this.buffer, TITLE_BASE * 4, titleLength));
    if (Atomics.load(this.#seq, HEADER.seq) !== before) return undefined;
    const title = decoder.decode(titleBytes.subarray(0, titleLength));
    return { frame, cols, rows, info, title, rowIndexes: picked, stamp: { frame, cols, rows } };
  }

  /** Every row of the current grid. */
  readAll(attempts: number = ROW_READ_ATTEMPTS): ScreenRowsRead | undefined {
    return this.readDirty(undefined, attempts);
  }

  #read(
    pick: (words: Uint32Array, cols: number, rows: number) => number[],
    attempts: number,
  ): ScreenRowsRead | undefined {
    for (let attempt = 0; attempt < Math.max(1, attempts); attempt += 1) {
      const read = this.#attempt(pick);
      if (read) return read;
    }
    return undefined;
  }

  #attempt(
    pick: (words: Uint32Array, cols: number, rows: number) => number[],
  ): ScreenRowsRead | undefined {
    const before = Atomics.load(this.#seq, HEADER.seq);
    if ((before & 1) !== 0) return undefined;
    const words = this.#words;
    const { cells, extras, placements } = this.#regions;
    const frame = words[HEADER.frame] ?? 0;
    const info = words.slice(HEADER.info, HEADER.info + INFO_WORDS);
    const cols = Math.min(info[INFO.cols] ?? 0, this.capCols);
    const rows = Math.min(info[INFO.rows] ?? 0, this.capRows);
    const picked = pick(words, cols, rows);
    const rowWords = cols * CELL_WORDS;
    const staged = this.#staging.reserve(picked.length, cols);
    picked.forEach((y, index) => {
      const from = cells + y * this.capCols * CELL_WORDS;
      staged.cells.set(words.subarray(from, from + rowWords), index * rowWords);
      const extra = extras + y * EXTRA_WORDS;
      staged.extras.set(words.subarray(extra, extra + EXTRA_WORDS), index * EXTRA_WORDS);
    });
    const placed = Math.min(words[HEADER.placements] ?? 0, MAX_PLACEMENTS);
    const placementWords = words.slice(placements, placements + placed * PLACEMENT_WORDS);
    const titleLength = Math.min(words[HEADER.titleLength] ?? 0, TITLE_BYTES);
    const titleBytes = this.#staging.title;
    titleBytes.set(new Uint8Array(this.buffer, TITLE_BASE * 4, titleLength));
    if (Atomics.load(this.#seq, HEADER.seq) !== before) return undefined;
    const title = decoder.decode(titleBytes.subarray(0, titleLength));
    const cellsOf = (index: number) =>
      staged.cells.subarray(index * rowWords, (index + 1) * rowWords);
    const extrasOf = (index: number) =>
      staged.extras.subarray(index * EXTRA_WORDS, (index + 1) * EXTRA_WORDS);
    return {
      frame,
      cols,
      rows,
      info,
      title,
      placements: placementWords,
      rowIndexes: picked,
      stamp: { frame, cols, rows },
      cells: cellsOf,
      extraWords: extrasOf,
      extras: (index) => decodeExtras(extrasOf(index)),
      text: (index) => rowText(cellsOf(index), cols, decodeExtras(extrasOf(index))),
    };
  }
}
