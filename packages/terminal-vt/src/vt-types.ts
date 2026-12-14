// Public value types exposed by the wasm VT wrapper (vt.ts). Kept separate so the runtime and
// terminal implementations stay focused on wasm calls.
import type { CursorStyle } from "./layout.ts";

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
