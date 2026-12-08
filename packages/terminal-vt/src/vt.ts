// Single-threaded wrapper around wasm libghostty-vt: hosts multiple terminals in one wasm instance. Shared by the parser worker and Node tests.
// React-free, uses only WebAssembly and TextEncoder/TextDecoder.

import {
  CELL_WORDS,
  CURSOR,
  CURSOR_STYLES,
  EXTRA_WORDS,
  INFO,
  INFO_WORDS,
  PLACEMENT_WORDS,
  decodeExtras,
  rawRowText,
  type CursorStyle,
} from "./layout.ts";
import { bindWasmExports } from "./wasm-exports.ts";

/** Maximum bytes fed into wasm in a single call (ADR-0028: slice writes into <=64 KB chunks). */
export const WRITE_SLICE_BYTES: number = 64 * 1024;

/** Scrollback lines retained for visible and recently visited terminals. */
export const RECENT_SCROLLBACK_LINES = 10_000;
/** Scrollback bytes retained for visible and recently visited terminals (10 MB, matching Herdr.app). */
export const RECENT_SCROLLBACK_BYTES = 10_000_000;
/** Scrollback lines retained for background terminals. */
export const BACKGROUND_SCROLLBACK_LINES = 2000;
/** Scrollback bytes retained for background terminals (2 MB, proportional to line budget). */
export const BACKGROUND_SCROLLBACK_BYTES = 2_000_000;

const DEFAULT_BYTES_PER_SCROLLBACK_LINE = 1000;

interface VtExports {
  readonly memory: WebAssembly.Memory;
  ghostty_wasm_alloc(len: number): number;
  ghostty_wasm_free(ptr: number, len: number): void;
  sigo_vt_new(
    cols: number,
    rows: number,
    scrollback: number,
    scrollbackBytes: number,
    trackOutputCwd: boolean,
  ): number;
  sigo_vt_free(term: number): void;
  sigo_vt_set_scrollback(term: number, lines: number, maxBytes: number): void;
  sigo_vt_write(term: number, ptr: number, len: number): void;
  sigo_vt_resize(
    term: number,
    cols: number,
    rows: number,
    cellWidth: number,
    cellHeight: number,
  ): number;
  sigo_vt_placements(term: number): number;
  sigo_vt_image(term: number, id: number, maxSide: number, maxBytes: number): number;
  sigo_vt_image_info(term: number): number;
  sigo_vt_info(term: number): number;
  sigo_vt_events(term: number): number;
  sigo_vt_events_len(term: number): number;
  sigo_vt_events_clear(term: number): void;
  sigo_vt_answers(term: number): number;
  sigo_vt_answers_len(term: number): number;
  sigo_vt_answers_clear(term: number): void;
  sigo_vt_buffer(term: number, which: number, history: number): number;
  sigo_vt_capture(term: number, full: number): number;
  sigo_vt_has_history_state(term: number): number;
  sigo_vt_history(term: number, start: number, count: number): number;
  sigo_vt_search(
    term: number,
    needle: number,
    len: number,
    caseSensitive: number,
    out: number,
    cap: number,
  ): number;
}

const FUNCTIONS = [
  "ghostty_wasm_alloc",
  "ghostty_wasm_free",
  "sigo_vt_new",
  "sigo_vt_free",
  "sigo_vt_set_scrollback",
  "sigo_vt_write",
  "sigo_vt_resize",
  "sigo_vt_info",
  "sigo_vt_events",
  "sigo_vt_events_len",
  "sigo_vt_events_clear",
  "sigo_vt_answers",
  "sigo_vt_answers_len",
  "sigo_vt_answers_clear",
  "sigo_vt_buffer",
  "sigo_vt_capture",
  "sigo_vt_has_history_state",
  "sigo_vt_history",
  "sigo_vt_search",
  "sigo_vt_placements",
  "sigo_vt_image",
  "sigo_vt_image_info",
] as const;

/** Largest exported kitty image side (device pixels); larger images are subsampled by an integer step (WebGL2 guarantees 4096). */
export const IMAGE_MAX_SIDE = 4096;
/** Largest exported kitty image (RGBA bytes); larger images are subsampled by an integer step. */
export const IMAGE_MAX_BYTES: number = 16 * 1024 * 1024;

/**
 * Pixels of one kitty image (copied, safe to retain): 8-bit RGBA, straight alpha, `width` x `height`. `imageWidth` x `imageHeight`
 * is the original size that placement source rects refer to (larger when subsampled). `generation` is the low 32 bits of the image stamp.
 */
export interface VtImage {
  readonly id: number;
  readonly generation: number;
  readonly width: number;
  readonly height: number;
  readonly imageWidth: number;
  readonly imageHeight: number;
  readonly rgba: Uint8Array<ArrayBuffer>;
}

/** Program actions requested via VT. Clipboard only accepts text written by OSC 52; reads are always rejected. */
export type VtEvent =
  | { readonly kind: "bell" }
  | { readonly kind: "title"; readonly title: string }
  | {
      readonly kind: "clipboard";
      readonly target: "standard" | "selection" | "primary";
      readonly text: string;
    };

export interface VtCursor {
  readonly x: number;
  readonly y: number;
  readonly inViewport: boolean;
  readonly visible: boolean;
  readonly blinking: boolean;
  readonly style: CursorStyle;
}

/**
 * Result of a screen capture. `cells`, `extras`, and `dirty` are views into wasm memory valid only until the next runtime call:
 * callers must copy them immediately. Rows with `dirty[y] === 1` were re-packed in this capture.
 */
export interface VtFrame {
  readonly cols: number;
  readonly rows: number;
  readonly full: boolean;
  readonly dirtyRows: number;
  readonly info: Uint32Array;
  readonly cells: Uint32Array;
  readonly extras: Uint32Array;
  readonly dirty: Uint8Array;
  /** Packed kitty placements (`info[INFO.placements]` x PLACEMENT_WORDS u32s, layout.ts `PLACEMENT`). */
  readonly placements: Uint32Array;
}

/** Packed scrollback rows (copied, safe to retain): `rows` rows x `cols` columns, same format as screen. */
export interface VtHistory {
  readonly start: number;
  readonly rows: number;
  readonly cols: number;
  readonly cells: Uint32Array;
  readonly extras: Uint32Array;
}

export interface SearchPoint {
  readonly x: number;
  /** Full coordinate: 0 is the oldest scrollback line. */
  readonly y: number;
}

export interface SearchMatch {
  readonly start: SearchPoint;
  readonly end: SearchPoint;
}

export interface SearchResult {
  readonly total: number;
  /** Ordered newest to oldest (descending start), at most `limit` matches. */
  readonly matches: readonly SearchMatch[];
}

/**
 * Screen SAB state corresponding to a history or search result (SIGO-287): the worker publishes pending screen updates before reading;
 * `frame` is the SAB frame number at that moment and `scrollback` is its scrollback count. When `held` is true, the program has
 * synchronized output (DEC 2026) enabled so the SAB lags behind terminal state and result coordinates do not match the current screen; retry later.
 */
export interface ScreenStamp {
  readonly frame: number;
  readonly scrollback: number;
  readonly held: boolean;
}

export type StampedHistory = VtHistory & ScreenStamp;
export type StampedSearch = SearchResult & ScreenStamp;

const encoder = new TextEncoder();
const NO_PLACEMENTS = new Uint32Array(0);
const decoder = new TextDecoder();
const CLIPBOARD_TARGETS = ["standard", "selection", "primary"] as const;

/** One wasm instance. Memory only grows; `memoryBytes` lets callers recreate on limit. */
export class VtRuntime {
  readonly #x: VtExports;
  readonly #scratch: number;
  readonly #terminals = new Set<VtTerminal>();

  constructor(instance: WebAssembly.Instance) {
    this.#x = bindWasmExports<VtExports>(instance.exports, FUNCTIONS);
    this.#scratch = this.#x.ghostty_wasm_alloc(WRITE_SLICE_BYTES);
    if (this.#scratch === 0) throw new Error("Insufficient wasm memory.");
  }

  get memoryBytes(): number {
    return this.#x.memory.buffer.byteLength;
  }

  createTerminal(
    cols: number,
    rows: number,
    scrollback: number = RECENT_SCROLLBACK_LINES,
    trackOutputCwd = false,
    scrollbackBytes?: number,
  ): VtTerminal {
    const lines = clampU32(scrollback);
    const maxBytes =
      scrollbackBytes === undefined ? defaultScrollbackBytes(lines) : clampU32(scrollbackBytes);
    const handle = this.#x.sigo_vt_new(
      clampSize(cols),
      clampSize(rows),
      lines,
      maxBytes,
      trackOutputCwd,
    );
    if (handle === 0) throw new Error("Insufficient wasm memory to create terminal.");
    const terminal = new VtTerminal(
      this.#x,
      this.#scratch,
      handle,
      () => this.#terminals.delete(terminal),
      {
        cols: clampSize(cols),
        rows: clampSize(rows),
      },
    );
    this.#terminals.add(terminal);
    return terminal;
  }

  get terminals(): number {
    return this.#terminals.size;
  }
}

/** Create a runtime from a compiled module (wasm requires no imports). */
export async function createVtRuntime(module: WebAssembly.Module): Promise<VtRuntime> {
  const instance = await WebAssembly.instantiate(module, {});
  return new VtRuntime(instance);
}

function clampSize(value: number): number {
  return Math.max(1, Math.min(0xffff, Math.floor(value)));
}

function clampU32(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(0xffff_ffff, Math.floor(value))) : 0;
}

/** Proportional default byte cap matching Herdr.app (1000 bytes per line: 10 MB for 10,000 lines, 2 MB for 2,000 lines, 0 for 0). */
export function defaultScrollbackBytes(lines: number): number {
  return clampU32(clampU32(lines) * DEFAULT_BYTES_PER_SCROLLBACK_LINE);
}

function clampPixels(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(0xffff, Math.round(value))) : 0;
}

export class VtTerminal {
  readonly #x: VtExports;
  readonly #scratch: number;
  readonly #release: () => void;
  #handle: number;
  #title = "";
  #cols: number;
  #rows: number;
  #cellWidth = 0;
  #cellHeight = 0;

  constructor(
    x: VtExports,
    scratch: number,
    handle: number,
    release: () => void,
    size: {
      readonly cols: number;
      readonly rows: number;
    },
  ) {
    this.#x = x;
    this.#scratch = scratch;
    this.#handle = handle;
    this.#release = release;
    this.#cols = size.cols;
    this.#rows = size.rows;
  }

  #live(): number {
    if (this.#handle === 0) throw new Error("Terminal has already been disposed.");
    return this.#handle;
  }

  /** Feed VT bytes (may split at any boundary; parser state persists across calls). Sliced into <=64 KB chunks. */
  write(bytes: Uint8Array): void {
    const handle = this.#live();
    for (let offset = 0; offset < bytes.byteLength; offset += WRITE_SLICE_BYTES) {
      const part = bytes.subarray(offset, offset + WRITE_SLICE_BYTES);
      new Uint8Array(this.#x.memory.buffer, this.#scratch, part.byteLength).set(part);
      this.#x.sigo_vt_write(handle, this.#scratch, part.byteLength);
    }
  }

  resize(cols: number, rows: number): void {
    this.#cols = clampSize(cols);
    this.#rows = clampSize(rows);
    this.#applySize();
  }

  /** Cell size in device pixels (0 = unknown): kitty placements convert between pixels and cells with it (SIGO-304). */
  setCellSize(width: number, height: number): void {
    const nextWidth = clampPixels(width);
    const nextHeight = clampPixels(height);
    if (nextWidth === this.#cellWidth && nextHeight === this.#cellHeight) return;
    this.#cellWidth = nextWidth;
    this.#cellHeight = nextHeight;
    this.#applySize();
  }

  #applySize(): void {
    this.#x.sigo_vt_resize(this.#live(), this.#cols, this.#rows, this.#cellWidth, this.#cellHeight);
  }

  /** Pixels of kitty image `id` on the active screen (undefined when it no longer exists). */
  image(id: number): VtImage | undefined {
    const handle = this.#live();
    const pointer = this.#x.sigo_vt_image(handle, id >>> 0, IMAGE_MAX_SIDE, IMAGE_MAX_BYTES);
    if (pointer === 0) return undefined;
    const buffer = this.#x.memory.buffer;
    const meta = new Uint32Array(buffer, this.#x.sigo_vt_image_info(handle), 5);
    const width = meta[0] ?? 0;
    const height = meta[1] ?? 0;
    return {
      id: id >>> 0,
      width,
      height,
      imageWidth: meta[2] ?? 0,
      imageHeight: meta[3] ?? 0,
      generation: meta[4] ?? 0,
      rgba: new Uint8Array(buffer, pointer, width * height * 4).slice(),
    };
  }

  /** Retain up to roughly `lines` scrollback lines and `maxBytes` page bytes (whichever limit is reached first trims oldest pages). */
  setScrollback(lines: number, maxBytes?: number): void {
    const nextLines = clampU32(lines);
    const nextBytes =
      maxBytes === undefined ? defaultScrollbackBytes(nextLines) : clampU32(maxBytes);
    this.#x.sigo_vt_set_scrollback(this.#live(), nextLines, nextBytes);
  }

  /** Capture screen: full screen when `full` is true, otherwise only pack dirty rows. */
  capture(full = false): VtFrame {
    const handle = this.#live();
    const result = this.#x.sigo_vt_capture(handle, full ? 1 : 0);
    if (result < 0) throw new Error("Insufficient wasm memory while reading screen.");
    const buffer = this.#x.memory.buffer;
    const info = new Uint32Array(buffer, this.#x.sigo_vt_info(handle), INFO_WORDS);
    const cols = info[INFO.cols] ?? 0;
    const rows = info[INFO.rows] ?? 0;
    const placed = info[INFO.placements] ?? 0;
    return {
      cols,
      rows,
      full: info[INFO.full] === 1,
      dirtyRows: info[INFO.dirtyRows] ?? 0,
      info,
      cells: new Uint32Array(
        buffer,
        this.#x.sigo_vt_buffer(handle, 0, 0),
        cols * rows * CELL_WORDS,
      ),
      extras: new Uint32Array(buffer, this.#x.sigo_vt_buffer(handle, 1, 0), rows * EXTRA_WORDS),
      dirty: new Uint8Array(buffer, this.#x.sigo_vt_buffer(handle, 2, 0), rows),
      // Skip the pointer call when nothing is placed: the common case keeps one fixed set of calls per capture.
      placements:
        placed > 0
          ? new Uint32Array(buffer, this.#x.sigo_vt_placements(handle), placed * PLACEMENT_WORDS)
          : NO_PLACEMENTS,
    };
  }

  /** Drain events since the last call (bell, title, OSC 52). */
  takeEvents(): VtEvent[] {
    const handle = this.#live();
    const length = this.#x.sigo_vt_events_len(handle);
    if (length === 0) return [];
    const bytes = new Uint8Array(
      this.#x.memory.buffer,
      this.#x.sigo_vt_events(handle),
      length,
    ).slice();
    this.#x.sigo_vt_events_clear(handle);
    const view = new DataView(bytes.buffer);
    const events: VtEvent[] = [];
    for (let at = 0; at + 6 <= length;) {
      const kind = bytes[at];
      const sub = bytes[at + 1] ?? 0;
      const size = view.getUint32(at + 2, true);
      const payload = bytes.subarray(at + 6, at + 6 + size);
      at += 6 + size;
      if (kind === 1) events.push({ kind: "bell" });
      else if (kind === 2) {
        this.#title = decoder.decode(payload);
        events.push({ kind: "title", title: this.#title });
      } else if (kind === 3)
        events.push({
          kind: "clipboard",
          target: CLIPBOARD_TARGETS[sub] ?? "standard",
          text: decoder.decode(payload),
        });
    }
    return events;
  }

  /**
   * Drain the VT's answers to program queries since the last call (SIGO-353): only complete kitty graphics answers (`ESC _ G ... ESC \\`)
   * are kept by the wasm side, in write order. Each answer is copied out and safe to retain.
   */
  takeAnswers(): Uint8Array<ArrayBuffer>[] {
    const handle = this.#live();
    const length = this.#x.sigo_vt_answers_len(handle);
    if (length === 0) return [];
    const bytes = new Uint8Array(
      this.#x.memory.buffer,
      this.#x.sigo_vt_answers(handle),
      length,
    ).slice();
    this.#x.sigo_vt_answers_clear(handle);
    const view = new DataView(bytes.buffer);
    const answers: Uint8Array<ArrayBuffer>[] = [];
    for (let at = 0; at + 4 <= length;) {
      const size = view.getUint32(at, true);
      answers.push(bytes.slice(at + 4, at + 4 + size));
      at += 4 + size;
    }
    return answers;
  }

  /** Title set by OSC 0/2 (updated with events; empty string if unset). */
  get title(): string {
    return this.#title;
  }

  /** Whether the secondary RenderState dedicated to scrollback history reads has been lazily allocated. */
  get hasHistoryState(): boolean {
    return this.#x.sigo_vt_has_history_state(this.#live()) !== 0;
  }

  /**
   * Read `count` scrollback lines starting at `start` (0 = oldest), packed in screen format. Capture screen before reading scrollback
   * (both render_state instances share terminal dirty flags, so uncaptured dirty rows are lost on scrollback reads).
   */
  history(start: number, count: number): VtHistory {
    const handle = this.#live();
    const chunks: { cells: Uint32Array; extras: Uint32Array; rows: number }[] = [];
    let cols = 0;
    let at = Math.max(0, Math.floor(start));
    let left = Math.max(0, Math.floor(count));
    while (left > 0) {
      const got = this.#x.sigo_vt_history(handle, at, left);
      if (got < 0) throw new Error("Insufficient wasm memory while reading scrollback.");
      if (got === 0) break;
      const buffer = this.#x.memory.buffer;
      cols =
        new Uint32Array(buffer, this.#x.sigo_vt_info(handle), INFO_WORDS)[INFO.historyCols] ?? 0;
      chunks.push({
        rows: got,
        cells: new Uint32Array(
          buffer,
          this.#x.sigo_vt_buffer(handle, 0, 1),
          got * cols * CELL_WORDS,
        ).slice(),
        extras: new Uint32Array(
          buffer,
          this.#x.sigo_vt_buffer(handle, 1, 1),
          got * EXTRA_WORDS,
        ).slice(),
      });
      at += got;
      left -= got;
    }
    const rows = chunks.reduce((sum, chunk) => sum + chunk.rows, 0);
    const cells = new Uint32Array(rows * cols * CELL_WORDS);
    const extras = new Uint32Array(rows * EXTRA_WORDS);
    let row = 0;
    for (const chunk of chunks) {
      cells.set(chunk.cells, row * cols * CELL_WORDS);
      extras.set(chunk.extras, row * EXTRA_WORDS);
      row += chunk.rows;
    }
    return { start: Math.max(0, Math.floor(start)), rows, cols, cells, extras };
  }

  /** Search screen and scrollback; empty string clears. Matches are ordered newest to oldest by start, up to `limit`. */
  search(
    needle: string,
    { caseSensitive = false, limit = 1000 }: { caseSensitive?: boolean; limit?: number } = {},
  ): SearchResult {
    const handle = this.#live();
    const bytes = encoder.encode(needle);
    const cap = Math.max(0, Math.floor(limit));
    // Fetch all matches first, then sort and slice: the library yields by page without ordering guarantees.
    const needlePtr = bytes.byteLength > 0 ? this.#x.ghostty_wasm_alloc(bytes.byteLength) : 0;
    try {
      if (bytes.byteLength > 0)
        new Uint8Array(this.#x.memory.buffer, needlePtr, bytes.byteLength).set(bytes);
      const total = this.#x.sigo_vt_search(
        handle,
        needlePtr,
        bytes.byteLength,
        caseSensitive ? 1 : 0,
        0,
        0,
      );
      if (total < 0) throw new Error("Terminal search failed.");
      if (total === 0) return { total: 0, matches: [] };
      const outLen = total * 4 * 4;
      const out = this.#x.ghostty_wasm_alloc(outLen);
      try {
        const again = this.#x.sigo_vt_search(
          handle,
          needlePtr,
          bytes.byteLength,
          caseSensitive ? 1 : 0,
          out,
          total,
        );
        const words = new Uint32Array(this.#x.memory.buffer, out, Math.max(0, again) * 4);
        const matches: SearchMatch[] = [];
        for (let index = 0; index + 4 <= words.length; index += 4)
          matches.push({
            start: { y: words[index] ?? 0, x: words[index + 1] ?? 0 },
            end: { y: words[index + 2] ?? 0, x: words[index + 3] ?? 0 },
          });
        matches.sort((a, b) => b.start.y - a.start.y || b.start.x - a.start.x);
        return { total, matches: matches.slice(0, cap) };
      } finally {
        this.#x.ghostty_wasm_free(out, outLen);
      }
    } finally {
      if (needlePtr !== 0) this.#x.ghostty_wasm_free(needlePtr, bytes.byteLength);
    }
  }

  free(): void {
    if (this.#handle === 0) return;
    this.#x.sigo_vt_free(this.#handle);
    this.#handle = 0;
    this.#release();
  }
}

/** Cursor state from a screen capture. */
export function frameCursor(info: Uint32Array): VtCursor {
  const flags = info[INFO.cursorFlags] ?? 0;
  return {
    x: info[INFO.cursorX] ?? 0,
    y: info[INFO.cursorY] ?? 0,
    inViewport: (flags & CURSOR.inViewport) !== 0,
    visible: (flags & CURSOR.visible) !== 0,
    blinking: (flags & CURSOR.blinking) !== 0,
    style: CURSOR_STYLES[info[INFO.cursorStyle] ?? 1] ?? "block",
  };
}

/**
 * Text of packed rows (for tests and copy), with trailing whitespace trimmed. When `unwrap` is true, soft-wrapped lines
 * are joined with the following row into a single logical line (matching core's `terminal.read`).
 */
export function packedLines(
  cells: Uint32Array,
  extras: Uint32Array,
  cols: number,
  rows: number,
  { unwrap = false }: { unwrap?: boolean } = {},
): string[] {
  const lines: string[] = [];
  let carry: string | undefined;
  for (let y = 0; y < rows; y += 1) {
    const row = decodeExtras(extras, y * EXTRA_WORDS);
    const offset = y * cols * CELL_WORDS;
    if (unwrap && row.wrapped) {
      carry = (carry ?? "") + rawRowText(cells, cols, row, offset);
      continue;
    }
    lines.push(((carry ?? "") + rawRowText(cells, cols, row, offset)).trimEnd());
    carry = undefined;
  }
  if (carry !== undefined) lines.push(carry.trimEnd());
  return lines;
}
