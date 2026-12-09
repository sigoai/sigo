// Dual-gear visible output clock (ADR-0047 decision 6): decides how long new screen output on a visible pane may wait before the
// renderer submits it. Output within 200 ms of local input on that pane, or the first output after quiet, submits immediately;
// sustained streaming output coalesces onto a shared 16 ms tick, stepping down to 32 ms while two or more panes stream at once or
// one pane exceeds 256 KB/s. Pure and clock-injected: callers pass timestamps (ms) and the screen's cumulative byte counter.

/** Output within this long after local input on the same pane submits with zero coalescing delay. */
export const INTERACTIVE_WINDOW_MS = 200;
/** A pane with no output for longer than this is quiet: its next output submits immediately and it stops counting as a stream. */
export const OUTPUT_QUIET_MS = 100;
/** Shared tick for one sustained stream (60 FPS). */
export const STREAM_TICK_MS = 16;
/** Shared tick under concurrent streams or a flood (30 FPS). */
export const BUSY_TICK_MS = 32;
/** Single-pane throughput above which the clock steps down to the busy tick. */
export const FLOOD_BYTES_PER_SECOND: number = 256 * 1024;
/** Throughput is measured over windows of at least this length. */
const RATE_WINDOW_MS = 250;

/** Delay before submitting: 0 passes through, otherwise the shared tick length. */
export type OutputDelay = 0 | typeof STREAM_TICK_MS | typeof BUSY_TICK_MS;

interface PaneClock {
  lastInput: number;
  lastOutput: number;
  windowStart: number;
  windowBytes: number;
  bytesPerSecond: number;
}

export class OutputClock {
  readonly #panes = new Map<number, PaneClock>();

  #pane(id: number): PaneClock {
    let pane = this.#panes.get(id);
    if (!pane) {
      pane = {
        lastInput: Number.NEGATIVE_INFINITY,
        lastOutput: Number.NEGATIVE_INFINITY,
        windowStart: 0,
        windowBytes: 0,
        bytesPerSecond: 0,
      };
      this.#panes.set(id, pane);
    }
    return pane;
  }

  /** Local input was sent from pane `id` at `now`. */
  input(id: number, now: number): void {
    this.#pane(id).lastInput = now;
  }

  /** Pane closed or released: it no longer counts as a stream. */
  forget(id: number): void {
    this.#panes.delete(id);
  }

  /** New output on pane `id` at `now`, with the screen's cumulative byte counter `bytes`; returns how long it may wait. */
  output(id: number, now: number, bytes: number): OutputDelay {
    const pane = this.#pane(id);
    const quiet = now - pane.lastOutput > OUTPUT_QUIET_MS;
    pane.lastOutput = now;
    if (quiet || bytes < pane.windowBytes) {
      // New burst, or the byte counter restarted on a new screen buffer: measure throughput from here.
      pane.windowStart = now;
      pane.windowBytes = bytes;
      pane.bytesPerSecond = 0;
    } else if (now - pane.windowStart >= RATE_WINDOW_MS) {
      pane.bytesPerSecond = ((bytes - pane.windowBytes) * 1000) / (now - pane.windowStart);
      pane.windowStart = now;
      pane.windowBytes = bytes;
    }
    if (quiet || now - pane.lastInput <= INTERACTIVE_WINDOW_MS) return 0;
    if (pane.bytesPerSecond > FLOOD_BYTES_PER_SECOND || this.#streams(now) >= 2)
      return BUSY_TICK_MS;
    return STREAM_TICK_MS;
  }

  #streams(now: number): number {
    let count = 0;
    for (const pane of this.#panes.values())
      if (now - pane.lastOutput <= OUTPUT_QUIET_MS) count += 1;
    return count;
  }
}
