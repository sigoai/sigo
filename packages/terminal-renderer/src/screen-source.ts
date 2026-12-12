import { INFO } from "@sigo/terminal-vt/layout";
import { EXTRA_USED_MASK, HEADER, ScreenRows, type RowStamp } from "@sigo/terminal-vt/screen";

// Screen SAB input (ADR-0028, ADR-0049 decisions 4 and 6): panes read directly from the shared screen written by the parser worker.
// No per-pane mirror: dirty rows are copied under the seqlock into the shared staging slice and handed straight to wasm (`setScreen`
// + `applyRows`). The writer calls `Atomics.notify` on the frame counter for each published frame; only panes placed on the stage arm
// an `Atomics.waitAsync` watcher (the renderer pool switches it on and off), falling back to polling every animation frame when
// waitAsync is unavailable.
import type { WebRenderer } from "#wasm";

/** Screen attached to a pane: zero-mirror row reader, Int32 view for waiting, and watcher state. */
export interface PaneScreen {
  readonly rows: ScreenRows;
  readonly words: Int32Array;
  /** Frame and grid last handed to wasm; undefined forces the next pull to read every row (fresh or rebound slot). */
  stamp: RowStamp | undefined;
  /** Frame number already handed to wasm (-1 = none). */
  applied: number;
  /** Alternate-screen mode of the frame applied to the current renderer slot. */
  alternateScreen: boolean;
  /** Replaced or pane closed: stop the wait loop. */
  stopped: boolean;
  /** Watcher armed only while the pane is placed on a visible stage with a renderer slot. */
  watching: boolean;
  /** Pause waitAsync once marked dirty; call this callback after pulling screen to resume watching the next frame. */
  resume: (() => void) | undefined;
  /** Kitty placements last handed to wasm (SIGO-304). */
  placements: Uint32Array;
}

const EMPTY_U32 = new Uint32Array(0);
/**
 * Seqlock attempts per pull: one. Under a flood the writer publishes continuously, so extra attempts mostly copy rows that are
 * thrown away; a failed pull retries on the output clock instead (frames.ts).
 */
const PULL_ATTEMPTS = 1;

/** Reusable buffers for batch-uploading dirty rows across FFI (grown on demand to avoid per-frame TypedArray allocations). */
let batchRows = new Uint16Array(0);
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
    rows: new ScreenRows(buffer),
    words: new Int32Array(buffer),
    stamp: undefined,
    applied: -1,
    alternateScreen: false,
    stopped: false,
    watching: false,
    resume: undefined,
    placements: EMPTY_U32,
  };
}

/** Whether the frame number has changed (checked once before drawing; skips reading if unchanged). */
export function screenChanged(screen: PaneScreen): boolean {
  return Atomics.load(screen.words, HEADER.frame) !== screen.applied;
}

/** Forget what the renderer slot holds: the next pull reads every row and re-sends kitty placements (fresh or reused slot). */
export function resetScreenSync(screen: PaneScreen): void {
  screen.stamp = undefined;
  screen.applied = -1;
  screen.alternateScreen = false;
  screen.placements = EMPTY_U32;
}

/** Screen text read from the SAB (no renderer slot needed): trailing whitespace and trailing blank rows trimmed. */
export function screenText(screen: PaneScreen): string {
  const read = screen.rows.readAll();
  if (!read) return "";
  const lines = read.rowIndexes.map((_, index) => read.text(index));
  while (lines.length && !lines.at(-1)) lines.pop();
  return lines.join("\n");
}

/**
 * Forward rows written since the last pull (every row after a slot was bound, which overwrites whatever a previous pane left in it) to the renderer. Returns undefined if the writer kept the lock or published mid-read (caller retries on the output clock),
 * or the kitty placements read with the frame once applied.
 * Row data lives in shared memory written by another thread: wasm validates length and row index per row, throwing on malformed rows so the caller fails the pane.
 */
export function pullScreen(screen: PaneScreen, target: WebRenderer): Uint32Array | undefined {
  const read = screen.rows.readDirty(screen.stamp, PULL_ATTEMPTS);
  if (!read) return undefined;
  const { info, rowIndexes } = read;
  const cols = Math.max(1, read.cols);
  const rows = Math.max(1, read.rows);
  target.setScreen(
    cols,
    rows,
    info[INFO.cursorX] ?? 0,
    info[INFO.cursorY] ?? 0,
    info[INFO.cursorFlags] ?? 0,
    info[INFO.cursorStyle] ?? 1,
    info[INFO.modes] ?? 0,
  );
  const count = rowIndexes.length;
  if (count === 1) {
    const y = rowIndexes[0];
    if (y !== undefined) target.applyRow(y, read.cells(0), activeExtras(read.extraWords(0)));
  } else if (count > 1) {
    const rowWords = read.cols * 4;
    // Rows sit back to back in the staging slice, so the whole batch is one view into it.
    const first = read.cells(0);
    const cells = new Uint32Array(first.buffer, first.byteOffset, count * rowWords);
    batchRows = growU16(batchRows, count);
    if (batchExtraSpans.length < count * 2) {
      batchExtraSpans = new Uint32Array(Math.max(count * 2, batchExtraSpans.length * 2, 128));
    }
    let extraOffset = 0;
    for (let index = 0; index < count; index += 1) {
      batchRows[index] = rowIndexes[index] ?? 0;
      const extra = activeExtras(read.extraWords(index));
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
      cells,
      extraOffset > 0 ? batchExtras.subarray(0, extraOffset) : EMPTY_U32,
      extraOffset > 0 ? batchExtraSpans.subarray(0, count * 2) : EMPTY_U32,
    );
  }
  // Kitty placements belong to the same frame as the rows (same seqlock), so images move with the text (SIGO-304).
  const placements = read.placements;
  if (placements.length > 0 || screen.placements.length > 0) {
    if (!sameWords(placements, screen.placements))
      target.setKittyPlacements(placements, read.frame);
    screen.placements = placements;
  }
  screen.stamp = read.stamp;
  screen.applied = read.frame;
  screen.alternateScreen = Boolean(info[INFO.altScreen]);
  return placements;
}

const DEFAULT_WAIT_TIMEOUT_MS = 5000;
let waitTimeoutMs = DEFAULT_WAIT_TIMEOUT_MS;

/** Override the watcher's fallback timeout (tests drive the timeout path quickly); undefined restores the default. */
export function setScreenWaitTimeout(ms: number | undefined): void {
  waitTimeoutMs = ms ?? DEFAULT_WAIT_TIMEOUT_MS;
}

type WaitAsync = (
  view: Int32Array,
  index: number,
  value: number,
  timeout: number,
) => { async: boolean; value: Promise<string> | string };

/**
 * Watch screen SAB frame changes while `screen.watching`: call `wake` once on a new frame and pause watching until the renderer calls
 * `screen.resume?.()` after pulling, then re-arm `Atomics.waitAsync`. This avoids thousands of wakeups per second during bursts while
 * dirty and waiting for the draw, with zero latency on idle single keystrokes. A wait that times out without a frame change re-arms
 * silently (no wake, no animation frame). Turning `watching` off lets an in-flight wait lapse without waking anything.
 */
export function watchScreen(
  screen: PaneScreen,
  wake: () => void,
  nextFrame: (run: () => void) => void,
): void {
  const waitAsync = (Atomics as unknown as { waitAsync?: WaitAsync }).waitAsync;
  let waiting = false;
  const arm = () => {
    if (screen.stopped || !screen.watching || waiting) return;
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
    const result = waitAsync(screen.words, HEADER.frame, seen, waitTimeoutMs);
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
