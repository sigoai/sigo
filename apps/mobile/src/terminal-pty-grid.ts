import type { TerminalGrid } from "@sigo/terminals/contract";

const same = (left: TerminalGrid | undefined, right: TerminalGrid) =>
  left?.cols === right.cols && left.rows === right.rows;

/**
 * What a mount that holds control knows about the PTY's size, by the rules of the Rust terminal machine's `PtyGrid`.
 * Size records follow the terminal's output, so older sizes can still arrive after this mount asked for a newer one.
 */
export class HeldPtyGrid {
  #reported: TerminalGrid | undefined;
  /** Sizes this mount asked for that no size record confirmed yet, oldest first. */
  #unconfirmed: TerminalGrid[] = [];
  #strayed = false;

  /** The PTY has a size this mount did not ask for; its next input puts the PTY back first. */
  get strayed() {
    return this.#strayed;
  }

  /** Another viewer moved the PTY for certain, so layout changes wait for the user's attention (ADR-0016). */
  get moved() {
    return this.#strayed && this.#unconfirmed.length === 0;
  }

  /** This mount asks for `grid`; core reports it back unless the PTY already has it. */
  expect(grid: TerminalGrid) {
    this.#strayed = false;
    if (this.#unconfirmed.length > 0 || !same(this.#reported, grid)) this.#unconfirmed.push(grid);
  }

  /** The Host daemon stated the size in a control record, for the holder to correct at once. */
  stated() {
    this.#strayed = false;
  }

  /** A size record arrived; `own` is the size this mount last asked for, if it holds control. */
  observe(reported: TerminalGrid, own: TerminalGrid | undefined) {
    this.#reported = reported;
    const sent = this.#unconfirmed.findIndex((grid) => same(grid, reported));
    // Core may skip sizes that a later resize replaced, so this confirms those before it.
    if (sent >= 0) this.#unconfirmed.splice(0, sent + 1);
    this.#strayed = sent < 0 && own !== undefined && !same(own, reported);
  }

  /** This mount no longer holds control. */
  release() {
    this.#unconfirmed = [];
    this.#strayed = false;
  }
}
