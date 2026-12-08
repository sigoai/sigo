// Learns whether a program redraws on SIGWINCH (SIGO-296) in the data-channel worker from core
// records: if the program outputs bytes within WINCH_RESPONSE_MS after a PTY size change (excluding
// the initial size on attach), it redraws; otherwise it does not. Core's full-screen resync right
// after resizing does not count as program output. Click fallback (redraw-wait.ts) only helps
// programs that redraw: static output (logs, finished commands) never redraws, so waiting until the
// cap slows switching down for nothing. The main thread skips waiting based on this. Re-learned on
// every size change (the program may change) and reported only when the conclusion changes. Pure
// logic; timers are injected as parameters.
import type { TerminalGrid } from "@sigo/terminals/contract";

import { isCoreSnapshot } from "./redraw-wait.ts";

/** Wait duration for program output after a resize: matches click fallback cap (REDRAW_WAIT_MS); waiting longer is futile if nothing arrives. */
export const WINCH_RESPONSE_MS = 150;

type Schedule = (ms: number, run: () => void) => () => void;

export class WinchResponse {
  readonly #schedule: Schedule;
  readonly #report: (redraws: boolean) => void;
  #size: TerminalGrid | undefined;
  /** Watching for program output after this size change. */
  #watching: (() => void) | undefined;
  /** Size just changed; core's full-screen resync has not arrived yet. */
  #snapshotDue = false;
  #known: boolean | undefined;

  constructor(schedule: Schedule, report: (redraws: boolean) => void) {
    this.#schedule = schedule;
    this.#report = report;
  }

  /** PTY size reported by core. */
  size(grid: TerminalGrid): void {
    const previous = this.#size;
    this.#size = grid;
    if (!previous || (previous.cols === grid.cols && previous.rows === grid.rows)) return;
    this.#watching?.();
    this.#snapshotDue = true;
    this.#watching = this.#schedule(WINCH_RESPONSE_MS, () => this.#settle(false));
  }

  /** Chunk of terminal output forwarded by core. */
  output(data: Uint8Array): void {
    if (!this.#watching) return;
    const snapshot = this.#snapshotDue && isCoreSnapshot(data);
    this.#snapshotDue = false;
    if (!snapshot) this.#settle(true);
  }

  dispose(): void {
    this.#watching?.();
    this.#watching = undefined;
  }

  #settle(redraws: boolean) {
    this.dispose();
    if (this.#known === redraws) return;
    this.#known = redraws;
    this.#report(redraws);
  }
}
