// Per-terminal mount state and screen-buffer capacity policy for the parser worker (worker.ts).
import { PLACEMENT, PLACEMENT_WORDS } from "./layout.ts";
import type { ScreenWriter } from "./screen.ts";
import type { VtTerminal } from "./vt.ts";

export interface Mounted {
  readonly vt: VtTerminal;
  screen: ScreenWriter;
  readonly queue: Uint8Array[];
  queued: number;
  /** Diagnostics only: marks waiting for their bytes to be parsed, then for a frame to be published. */
  traceWrites?: { id: number; remaining: number }[] | undefined;
  traces?: number[] | undefined;
  dirty: boolean;
  /** Timestamp when synchronized output began; undefined when inactive. */
  heldSince: number | undefined;
  /** Dirty rows were consumed during synchronized output; requires a full screen publish once released. */
  needsFull: boolean;
  /** Timestamp of the last publish (`clock.now()`); coalescing interval is measured from here. */
  publishedAt: number;
  /** Kitty images whose pixels were sent, by image id -> generation; pruned to the placed set on every publish (SIGO-304). */
  readonly images: Map<number, number>;
  /**
   * No output fed yet. A blank grid larger than the hinted SAB (the unheld 200x120 before Presize) is not published, so the
   * SAB only grows once real output needs the larger grid (ADR-0049 decision 4).
   */
  pristine: boolean;
  /**
   * Hidden mount not yet at its pane's grid (the core's unheld 200x120 before Presize): captures wait for the first resize, an
   * explicit `capture`, or {@link DEFERRED_CAPTURE_MAX_MS}. A capture at that grid leaves about 2.5 MiB of wasm pages per terminal
   * that wasm memory never returns (SIGO-524 follow-up M1). Bytes are still parsed and events still flow.
   */
  deferred: ReturnType<typeof setTimeout> | undefined;
}

/** Longest a hidden mount's capture is deferred when neither Presize nor showing the pane releases it. */
export const DEFERRED_CAPTURE_MAX_MS = 30_000;

/** Image id -> generation referenced by packed placements. */
export function placedImages(placements: Uint32Array): Map<number, number> {
  const placed = new Map<number, number>();
  for (let base = 0; base + PLACEMENT_WORDS <= placements.length; base += PLACEMENT_WORDS)
    placed.set(
      placements[base + PLACEMENT.image] ?? 0,
      placements[base + PLACEMENT.generation] ?? 0,
    );
  return placed;
}

/** Pad screen buffer capacity relative to grid size so small window resizes avoid reallocating the SAB. */
export function capacity(value: number): number {
  return Math.ceil((value * 5) / 4 / 8) * 8;
}

/** A shrink to a grid covering less than this share of the SAB's cell capacity reallocates a compact SAB (ADR-0049 decision 4). */
export const SCREEN_SHRINK_RATIO = 0.5;
/** SABs at or below this cell capacity are already compact and never shrink further. */
export const SCREEN_COMPACT_FLOOR_CELLS: number = 80 * 24;

/**
 * First SAB capacity: hinted mounts get exactly the layout-predicted grid, even when the mount grid is the larger unheld
 * 200x120 (a later publish grows the SAB if output arrives before Presize); unhinted mounts pad the grid.
 */
export function initialCapacity(
  cols: number,
  rows: number,
  hint: { readonly cols: number; readonly rows: number } | undefined,
): readonly [number, number] {
  if (!hint) return [capacity(cols), capacity(rows)];
  return [hint.cols, hint.rows];
}

/**
 * Compact capacity for a grid that fits `screen`, or undefined when the SAB should stay: the grid must cover less than
 * {@link SCREEN_SHRINK_RATIO} of a capacity above the floor, and the padded compact capacity must actually be smaller
 * (padding small grids to multiples of 8 can leave them under half of their own fresh capacity).
 */
export function compactCapacity(
  screen: ScreenWriter,
  cols: number,
  rows: number,
): readonly [number, number] | undefined {
  const cells = screen.capCols * screen.capRows;
  if (cells <= SCREEN_COMPACT_FLOOR_CELLS || cols * rows >= cells * SCREEN_SHRINK_RATIO)
    return undefined;
  const compactCols = Math.min(capacity(cols), screen.capCols);
  const compactRows = Math.min(capacity(rows), screen.capRows);
  return compactCols * compactRows < cells ? [compactCols, compactRows] : undefined;
}
