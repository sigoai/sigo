// Full first-screen frame (ADR-0028 "Mount Policy", SIGO-293): after mounting, Host daemon first forwards the core replay screen (size + a burst of output),
// followed by new PTY output. Records have no "replay end" marker, so infer completion from arrival cadence: start after first learning size or receiving output,
// consider complete when output pauses for `settleMs` (replay is sent in one burst), or wait at most `capMs` under continuous output. Stop checking afterward.
// Unmounted remote terminal switches wait for this (the only wait in the system), so keep it short: pause is two frames.

export interface FirstScreenPorts {
  /** Timer scheduler (swapped with fake timers in tests); returns a cancel function. */
  schedule(ms: number, run: () => void): () => void;
  /** First screen is complete (called only once). */
  ready(): void;
}

export const FIRST_SCREEN_SETTLE_MS = 32;
export const FIRST_SCREEN_CAP_MS = 1000;

export class FirstScreen {
  readonly #ports: FirstScreenPorts;
  readonly #settleMs: number;
  readonly #capMs: number;
  #done = false;
  #cancelSettle: (() => void) | undefined;
  #cancelCap: (() => void) | undefined;

  constructor(
    ports: FirstScreenPorts,
    settleMs = FIRST_SCREEN_SETTLE_MS,
    capMs = FIRST_SCREEN_CAP_MS,
  ) {
    this.#ports = ports;
    this.#settleMs = settleMs;
    this.#capMs = capMs;
  }

  get done(): boolean {
    return this.#done;
  }

  /** Learned PTY size or received a chunk of output: replay is still arriving, restart the settle timer. */
  activity(): void {
    if (this.#done) return;
    this.#cancelCap ??= this.#ports.schedule(this.#capMs, () => this.#finish());
    this.#cancelSettle?.();
    this.#cancelSettle = this.#ports.schedule(this.#settleMs, () => this.#finish());
  }

  /** Mount disposed: stop reporting. */
  dispose(): void {
    this.#done = true;
    this.#clear();
  }

  #finish() {
    if (this.#done) return;
    this.#done = true;
    this.#clear();
    this.#ports.ready();
  }

  #clear() {
    this.#cancelSettle?.();
    this.#cancelCap?.();
    this.#cancelSettle = undefined;
    this.#cancelCap = undefined;
  }
}
