import type { VtEvent } from "@sigo/terminal-engine/parser";

/** Larger texts are dropped (ADR-0017). */
const MAX_BYTES = 1024 * 1024;
/** The computer sends stored output without a pause; after one this long, output is new. */
const REPLAY_GAP_MS = 1000;
const encoder = new TextEncoder();

/**
 * Chooses the texts that a program may put on the clipboard with OSC 52. Opening or resuming a
 * terminal replays its stored output, where old copies must not replace what the user copied since.
 * The stream does not mark the end of that replay, so output counts as new after a pause, or after
 * the program got input from this page.
 */
export class ProgramClipboard {
  #live = false;
  #lastOutput: number | undefined;

  /** Stored output comes next. */
  replaying(): void {
    this.#live = false;
    this.#lastOutput = undefined;
  }

  /** The program got input from this page. */
  answered(): void {
    this.#live = true;
  }

  /** Output is new, not a replay of stored output. */
  get live(): boolean {
    return this.#live;
  }

  /** The text to copy after one piece of output, which arrived at `now` and gave these events. */
  output(events: readonly VtEvent[], now: number): string | undefined {
    if (this.#lastOutput !== undefined && now - this.#lastOutput >= REPLAY_GAP_MS)
      this.#live = true;
    this.#lastOutput = now;
    if (!this.#live) return undefined;
    return events
      .filter((event) => event.kind === "clipboard")
      .findLast(
        ({ target, text }) =>
          target === "standard" &&
          // At least one byte per UTF-16 unit, so most long texts need no encoding.
          text.length <= MAX_BYTES &&
          encoder.encode(text).byteLength <= MAX_BYTES,
      )?.text;
  }
}
