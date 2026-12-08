import type { TerminalRenderer } from "@sigo/terminal-renderer/client";

import { latencyTracer } from "../../dev-hud/dev-hud-runtime.ts";

const HISTORY = 32;

/** Matches tagged parser publications to actual visible submissions. The SAB may be drawn
 * before the parser's trace message reaches the main thread, so keep recent submissions.
 */
export class LatencyPresentation {
  readonly #recent: { frame: number; at: number }[] = [];
  readonly #pending = new Map<number, readonly number[]>();

  constructor(renderer: TerminalRenderer, signal: AbortSignal) {
    const stop = renderer.observePresented(this.#presented);
    signal.addEventListener("abort", stop, { once: true });
  }

  reset(): void {
    this.#recent.length = 0;
    this.#pending.clear();
  }

  published(frame: number, traces: readonly number[]): void {
    const oldest = this.#recent[0];
    // If the history overflowed, the first presentation is unknown. Do not report a later one.
    if (this.#recent.length === HISTORY && oldest && frame < oldest.frame) return;
    const drawn = this.#recent.find((entry) => entry.frame >= frame);
    if (drawn) latencyTracer().painted(traces, drawn.at);
    else {
      if (this.#pending.size === HISTORY) {
        const oldestPending = this.#pending.keys().next().value;
        if (oldestPending !== undefined) this.#pending.delete(oldestPending);
      }
      this.#pending.set(frame, traces);
    }
  }

  readonly #presented = (frame: number): void => {
    if (frame < 0 || this.#recent.at(-1)?.frame === frame) return;
    const at = performance.now();
    this.#recent.push({ frame, at });
    if (this.#recent.length > HISTORY) this.#recent.shift();
    for (const [published, traces] of this.#pending) {
      if (published > frame) break;
      this.#pending.delete(published);
      latencyTracer().painted(traces, at);
    }
  };
}
