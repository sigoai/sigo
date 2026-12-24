// Ghostty's parser in the browser. One VtRuntime hosts many terminals. It does not import the
// renderer, so a Worker that only parses does not download it; the two meet in `ScreenUpdate`.
import {
  CELL_WORDS,
  EXTRA_WORDS,
  INFO,
  INFO_WORDS,
  PLACEMENT_WORDS,
} from "@sigo/terminal-vt/layout";

import { droppedRows } from "./dropped-rows.ts";
import { KeyEncoder, type InputModes, type KeyPress } from "./key-encoder.ts";
import { MouseEncoder, type MouseReport } from "./mouse-encoder.ts";
import type {
  ScreenUpdate,
  SearchMatch,
  SearchResult,
  VtEvent,
  VtFrame,
  VtHistory,
  VtImage,
} from "./vt-types.ts";
import {
  FUNCTIONS,
  clampPixels,
  clampSize,
  clampU32,
  defaultScrollbackBytes,
  type VtExports,
} from "./vt-wasm.ts";
import { bindWasmExports } from "./wasm-exports.ts";

export type { InputModes, KeyPress } from "./key-encoder.ts";
export { MOUSE_ACTION, type MouseAction, type MouseReport } from "./mouse-encoder.ts";
export { frameCursor, packedLines } from "./vt-decode.ts";
export { defaultScrollbackBytes } from "./vt-wasm.ts";
export type {
  ScreenUpdate,
  SearchMatch,
  SearchPoint,
  SearchResult,
  VtCursor,
  VtEvent,
  VtFrame,
  VtHistory,
  VtImage,
} from "./vt-types.ts";

/** Maximum bytes fed into wasm in a single call (ADR-0028: slice writes into <=64 KB chunks). */
export const WRITE_SLICE_BYTES: number = 64 * 1024;

/** Small enough that one slice of empty lines never replaces a whole recent history. */
const COUNTED_SLICE_BYTES = 4096;

/** Scrollback lines retained for visible and recently visited terminals. */
export const RECENT_SCROLLBACK_LINES = 10_000;
/** Scrollback bytes retained for visible and recently visited terminals (10 MB, matching Herdr.app). */
export const RECENT_SCROLLBACK_BYTES = 10_000_000;
/** Scrollback lines retained for background terminals. */
export const BACKGROUND_SCROLLBACK_LINES = 2000;
/** Scrollback bytes retained for background terminals (2 MB, proportional to line budget). */
export const BACKGROUND_SCROLLBACK_BYTES = 2_000_000;

/** Largest exported kitty image side (device pixels); larger images are subsampled by an integer step (WebGL2 guarantees 4096). */
export const IMAGE_MAX_SIDE = 4096;
/** Largest exported kitty image (RGBA bytes); larger images are subsampled by an integer step. */
export const IMAGE_MAX_BYTES: number = 16 * 1024 * 1024;

const encoder = new TextEncoder();
const NO_PLACEMENTS = new Uint32Array(0);
const decoder = new TextDecoder();
const CLIPBOARD_TARGETS = ["standard", "selection", "primary"] as const;

/** One wasm instance. Memory only grows; `memoryBytes` lets callers recreate on limit. */
export class VtRuntime {
  readonly #x: VtExports;
  readonly #scratch: number;
  readonly #terminals = new Set<VtTerminal>();
  #keys: KeyEncoder | undefined;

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
      () => (this.#keys ??= new KeyEncoder(this.#x)),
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

/** Download and compile the parser. Call it once, when the first terminal opens. */
export function loadParser(): Promise<WebAssembly.Module> {
  return WebAssembly.compileStreaming(fetch(new URL("../wasm/ghostty-vt.wasm", import.meta.url)));
}

/** Create a runtime from the compiled parser. The module can be shared; a runtime cannot. */
export async function createVtRuntime(module: WebAssembly.Module): Promise<VtRuntime> {
  return new VtRuntime(await WebAssembly.instantiate(module, {}));
}

export class VtTerminal {
  readonly #x: VtExports;
  readonly #scratch: number;
  readonly #release: () => void;
  readonly #keys: () => KeyEncoder;
  /** Created with the first report. It remembers the last cell, so each terminal has its own. */
  #mouse: MouseEncoder | undefined;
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
    keys: () => KeyEncoder,
    size: {
      readonly cols: number;
      readonly rows: number;
    },
  ) {
    this.#x = x;
    this.#scratch = scratch;
    this.#handle = handle;
    this.#release = release;
    this.#keys = keys;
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

  /**
   * Like `write`, and returns how many of the oldest history lines were dropped, so that a reader can
   * keep its place. While the alternate screen is shown there is no history, and it returns 0.
   */
  writeCounting(bytes: Uint8Array): number {
    let dropped = 0;
    for (let offset = 0; offset < bytes.byteLength; offset += COUNTED_SLICE_BYTES) {
      const part = bytes.subarray(offset, offset + COUNTED_SLICE_BYTES);
      dropped += droppedRows(this.#x, this.#x.sigo_vt_raw(this.#live()), () => this.write(part));
    }
    return dropped;
  }

  /** The bytes of a key press for the program's current modes. */
  encodeKey(press: KeyPress): Uint8Array<ArrayBuffer> {
    return this.#keys().encode(this.#x.sigo_vt_raw(this.#live()), press);
  }

  /** The program's current input modes, without a capture. */
  inputModes(): InputModes {
    return this.#keys().modes(this.#x.sigo_vt_raw(this.#live()));
  }

  /** The bytes of a mouse event, or none when the program did not ask for it. Needs `setCellSize`. */
  encodeMouse(report: MouseReport): Uint8Array<ArrayBuffer> {
    const terminal = this.#x.sigo_vt_raw(this.#live());
    this.#mouse ??= new MouseEncoder(this.#x);
    return this.#mouse.encode(terminal, report, {
      cols: this.#cols,
      rows: this.#rows,
      cellWidth: Math.max(1, this.#cellWidth),
      cellHeight: Math.max(1, this.#cellHeight),
    });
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

  /**
   * The rows that changed since the last capture (every row when `full`), copied for
   * `TerminalRenderer.applyScreen`. The buffers are transferable.
   */
  takeScreen(full = false): ScreenUpdate {
    const frame = this.capture(full);
    const rowWords = frame.cols * CELL_WORDS;
    const rows: number[] = [];
    for (let y = 0; y < frame.rows; y += 1) if (full || frame.dirty[y] === 1) rows.push(y);
    const cells = new Uint32Array(rows.length * rowWords);
    const extras = new Uint32Array(rows.length * EXTRA_WORDS);
    for (const [at, y] of rows.entries()) {
      cells.set(frame.cells.subarray(y * rowWords, (y + 1) * rowWords), at * rowWords);
      extras.set(frame.extras.subarray(y * EXTRA_WORDS, (y + 1) * EXTRA_WORDS), at * EXTRA_WORDS);
    }
    return { info: frame.info.slice(), rows: Uint16Array.from(rows), cells, extras };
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
    this.#mouse?.free();
    this.#mouse = undefined;
    this.#x.sigo_vt_free(this.#handle);
    this.#handle = 0;
    this.#release();
  }
}
