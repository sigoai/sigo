// Fallback "program finished redrawing at new size" wait (SIGO-299): tracks core records in the data channel worker --
// once the PTY size reaches the target size, subsequent program output (redraw triggered by SIGWINCH) that stays quiet for 32 ms counts as done.
// The full-screen resync sent by core right after resizing (`CAN ESC [ ! p` prefix, observed within 1 ms after size update) is a reflow of old content by core and does not count;
// local reflow does not go through core and also does not count. Resets if the PTY is resized away. Timeout upper bound is set by the main thread (REDRAW_WAIT_MS). Pure logic; timer passed via parameter.
import type { TerminalGrid } from "@sigo/terminals/contract";

/** Redraw is considered complete after output stays quiet for this duration. */
export const REDRAW_QUIET_MS = 32;

type Schedule = (ms: number, run: () => void) => () => void;

/** core's full-screen resync starts with CAN (cancel in-progress sequence) + DECSTR. */
const SNAPSHOT_PREFIX = [0x18, 0x1b, 0x5b, 0x21, 0x70];

/** Whether this output is core's immediate post-resize full-screen resync rather than program text. */
export function isCoreSnapshot(data: Uint8Array): boolean {
  return SNAPSHOT_PREFIX.every((byte, index) => data[index] === byte);
}

const same = (a: TerminalGrid, b: TerminalGrid) => a.cols === b.cols && a.rows === b.rows;

export class RedrawWait {
  readonly done: Promise<void>;
  readonly target: TerminalGrid;
  readonly #schedule: Schedule;
  #resolve!: () => void;
  #atTarget = false;
  /** Target size just reached, awaiting core's full-screen resync. */
  #snapshotDue = false;
  #quiet: (() => void) | undefined;

  constructor(target: TerminalGrid, schedule: Schedule) {
    this.target = target;
    this.#schedule = schedule;
    this.done = new Promise((resolve) => (this.#resolve = resolve));
  }

  /** PTY size reported by core. */
  size(grid: TerminalGrid): void {
    const reached = same(grid, this.target);
    if (reached && !this.#atTarget) this.#snapshotDue = true;
    this.#atTarget = reached;
    if (reached) return;
    this.#quiet?.();
    this.#quiet = undefined;
  }

  /** Chunk of terminal output forwarded by core. */
  output(data: Uint8Array): void {
    if (!this.#atTarget) return;
    const snapshot = this.#snapshotDue && isCoreSnapshot(data);
    this.#snapshotDue = false;
    if (snapshot) return;
    this.#quiet?.();
    this.#quiet = this.#schedule(REDRAW_QUIET_MS, () => this.#resolve());
  }

  /** Stop waiting (mount ended or target changed). */
  cancel(): void {
    this.#quiet?.();
    this.#resolve();
  }
}
