import { EXTRA_USED_MASK, HEADER, ScreenReader } from "@sigo/terminal-vt/screen";

// Screen SAB input (ADR-0028, SIGO-285): panes read directly from the shared screen written by the parser worker.
// The writer calls `Atomics.notify` on the frame counter for each published frame; here `Atomics.waitAsync` waits for frame changes and schedules the pane in the next draw batch,
// falling back to polling the frame counter every animation frame when waitAsync is unavailable. Only rows with changed frame numbers are passed to wasm (`setScreen` + `applyRow`).
import type { WebRenderer } from "#wasm";

/** Screen attached to a pane: reader, Int32 view for waiting, and lifecycle callbacks. */
export interface PaneScreen {
  readonly reader: ScreenReader;
  readonly words: Int32Array;
  /** Frame number already handed to wasm. */
  applied: number;
  /** Replaced or pane closed: stop the wait loop. */
  stopped: boolean;
  /** Pause waitAsync once marked dirty; call this callback after pulling screen to resume watching the next frame. */
  resume: (() => void) | undefined;
  /** Kitty placements last handed to wasm (SIGO-304). */
  placements: Uint32Array;
}

/** info slot indices (must match @sigo/terminal-vt layout.ts INFO). */
const INFO = { cursorX: 4, cursorY: 5, cursorFlags: 6, cursorStyle: 7, modes: 8 } as const;
const EMPTY_U32 = new Uint32Array(0);

/** Reusable buffers for batch-uploading dirty rows across FFI (grown on demand to avoid per-frame TypedArray allocations). */
let batchRows = new Uint16Array(0);
let batchCells = new Uint32Array(0);
let batchExtras = new Uint32Array(0);
let batchExtraSpans = new Uint32Array(0);

function growU16(current: Uint16Array<ArrayBuffer>, needed: number): Uint16Array<ArrayBuffer> {
  if (current.length >= needed) return current;
  return new Uint16Array(Math.max(needed, current.length * 2, 64));
}

function growU32(current: Uint32Array<ArrayBuffer>, needed: number): Uint32Array<ArrayBuffer> {
  if (current.length >= needed) return current;
  const next = new Uint32Array(Math.max(needed, current.length * 2, 256));
  next.set(current);
  return next;
}

/** Extract the active slice of a row's extras buffer: returns an empty view when unused, skipping a 1 KiB no-op copy. */
function activeExtras(words: Uint32Array): Uint32Array {
  const used = (words[0] ?? 0) & EXTRA_USED_MASK;
  if (used === 0) return EMPTY_U32;
  return words.subarray(0, Math.min(1 + used, words.length));
}

function sameWords(a: Uint32Array, b: Uint32Array): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return false;
  return true;
}

export function openScreen(buffer: SharedArrayBuffer): PaneScreen {
  return {
    reader: new ScreenReader(buffer),
    words: new Int32Array(buffer),
    applied: -1,
    stopped: false,
    resume: undefined,
    placements: EMPTY_U32,
  };
}

/** Whether the frame number has changed (checked once before drawing; skips reading if unchanged). */
export function screenChanged(screen: PaneScreen): boolean {
  return Atomics.load(screen.words, HEADER.frame) !== screen.applied;
}

/**
 * Forward rows whose frame changed to the renderer. Returns false if the writer is mid-update (caller retries next frame), or true once read.
 * Row data lives in shared memory written by another thread: wasm validates length and row index per row, throwing on malformed rows so the caller fails the pane.
 */
export function pullScreen(screen: PaneScreen, target: WebRenderer): boolean {
  const snapshot = screen.reader.read();
  if (!snapshot) return false;
  const { info, changedRows } = snapshot;
  const cols = Math.max(1, snapshot.cols);
  const rows = Math.max(1, snapshot.rows);
  target.setScreen(
    cols,
    rows,
    info[INFO.cursorX] ?? 0,
    info[INFO.cursorY] ?? 0,
    info[INFO.cursorFlags] ?? 0,
    info[INFO.cursorStyle] ?? 1,
    info[INFO.modes] ?? 0,
  );
  // When dimensions change, wasm clears the grid; the reader also returns all rows on resize.
  const count = changedRows.length;
  if (count === 1) {
    const y = changedRows[0];
    if (y !== undefined) {
      target.applyRow(y, screen.reader.rowCells(y), activeExtras(screen.reader.rowExtraWords(y)));
    }
  } else if (count > 1) {
    const rowWords = cols * 4;
    batchRows = growU16(batchRows, count);
    if (batchCells.length < count * rowWords) {
      batchCells = new Uint32Array(Math.max(count * rowWords, batchCells.length * 2));
    }
    if (batchExtraSpans.length < count * 2) {
      batchExtraSpans = new Uint32Array(Math.max(count * 2, batchExtraSpans.length * 2, 128));
    }
    let extraOffset = 0;
    for (let index = 0; index < count; index += 1) {
      const y = changedRows[index];
      if (y === undefined) continue;
      batchRows[index] = y;
      batchCells.set(screen.reader.rowCells(y), index * rowWords);
      const extra = activeExtras(screen.reader.rowExtraWords(y));
      batchExtraSpans[index * 2] = extraOffset;
      batchExtraSpans[index * 2 + 1] = extra.length;
      if (extra.length > 0) {
        batchExtras = growU32(batchExtras, extraOffset + extra.length);
        batchExtras.set(extra, extraOffset);
        extraOffset += extra.length;
      }
    }
    target.applyRows(
      batchRows.subarray(0, count),
      batchCells.subarray(0, count * rowWords),
      extraOffset > 0 ? batchExtras.subarray(0, extraOffset) : EMPTY_U32,
      extraOffset > 0 ? batchExtraSpans.subarray(0, count * 2) : EMPTY_U32,
    );
  }
  // Kitty placements belong to the same frame as the rows (same seqlock), so images move with the text (SIGO-304).
  const placements = snapshot.placements;
  if (placements.length > 0 || screen.placements.length > 0) {
    if (!sameWords(placements, screen.placements))
      target.setKittyPlacements(placements, snapshot.frame);
    screen.placements = placements;
  }
  screen.applied = snapshot.frame;
  return true;
}

const WAIT_TIMEOUT_MS = 5000;

type WaitAsync = (
  view: Int32Array,
  index: number,
  value: number,
  timeout: number,
) => { async: boolean; value: Promise<string> | string };

/**
 * Watch screen SAB frame changes: call `wake` once on a new frame and pause watching until the renderer calls `screen.resume?.()` after pulling,
 * then re-arm `Atomics.waitAsync`. This avoids thousands of wakeups per second during bursts while dirty and waiting for rAF, with zero latency on idle single keystrokes.
 */
export function watchScreen(
  screen: PaneScreen,
  wake: () => void,
  nextFrame: (run: () => void) => void,
): void {
  const waitAsync = (Atomics as unknown as { waitAsync?: WaitAsync }).waitAsync;
  let waiting = false;
  const arm = () => {
    if (screen.stopped || waiting) return;
    const seen = Atomics.load(screen.words, HEADER.frame);
    if (seen !== screen.applied) {
      wake();
      return;
    }
    if (!waitAsync) {
      waiting = true;
      nextFrame(() => {
        waiting = false;
        arm();
      });
      return;
    }
    // With timeout: an old wait does not hang forever if the SAB is replaced.
    const result = waitAsync(screen.words, HEADER.frame, seen, WAIT_TIMEOUT_MS);
    waiting = true;
    if (result.async && typeof result.value !== "string") {
      void result.value.then(() => {
        waiting = false;
        arm();
      });
    } else {
      queueMicrotask(() => {
        waiting = false;
        arm();
      });
    }
  };
  screen.resume = arm;
  arm();
}
