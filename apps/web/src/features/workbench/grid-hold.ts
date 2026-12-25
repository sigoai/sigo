import type { TerminalGrid } from "./terminal-surface.ts";

/** Passes on the measured size of a pane. While a divider moves it waits, and only the last one goes on. */
export class GridHold {
  readonly #send: (grid: TerminalGrid) => void;
  #held = false;
  #waiting: TerminalGrid | undefined;

  constructor(send: (grid: TerminalGrid) => void) {
    this.#send = send;
  }

  measured(grid: TerminalGrid): void {
    if (this.#held) this.#waiting = grid;
    else this.#send(grid);
  }

  hold(held: boolean): void {
    this.#held = held;
    const grid = this.#waiting;
    this.#waiting = undefined;
    if (!held && grid) this.#send(grid);
  }
}
