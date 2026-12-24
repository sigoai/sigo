import { latencyTracer } from "../dev-hud/dev-hud-runtime.ts";
import type { LatencyTracer } from "../dev-hud/latency-trace.ts";
import type { TerminalScreen, TerminalWorkerCommand } from "./terminal-port.ts";

/**
 * Follows each key of one terminal to the frame that shows its echo, for the developer HUD. It does
 * nothing while the HUD is off. The channel's times come with the screen, so an echo is the first
 * output after the key left the channel Worker.
 */
export class KeyTrace {
  readonly #tracer: LatencyTracer;
  /** When the last key went down that has typed nothing yet. */
  #pressed: number | undefined;
  #sending: { readonly id: number; readonly key: number }[] = [];
  #drawing: number[] = [];

  constructor(input: EventTarget, signal: AbortSignal, tracer = latencyTracer()) {
    this.#tracer = tracer;
    if (!tracer.enabled) return;
    // Before the listener that types the key.
    input.addEventListener("keydown", ({ timeStamp }) => (this.#pressed = timeStamp), {
      capture: true,
      signal,
    });
  }

  command(command: TerminalWorkerCommand): void {
    if (command.kind === "type" && command.input.kind !== "paste") this.#typed();
    if (command.kind === "drawn" && this.#drawing.length > 0)
      this.#tracer.painted(this.#drawing.splice(0), performance.now());
  }

  #typed(): void {
    const key = this.#pressed;
    this.#pressed = undefined;
    if (key === undefined) return;
    const id = this.#tracer.begin(this, key, false);
    if (id === undefined) return;
    // The browser has no time from the computer's core.
    this.#tracer.settleCore(id, undefined);
    this.#sending.push({ id, key });
  }

  screen({ times }: Pick<TerminalScreen, "times">): void {
    if (this.#sending.length === 0 || !times?.sentAt || !times.arrivedAt) return;
    const sentAt = times.sentAt - performance.timeOrigin;
    const sent = this.#sending.filter(({ key }) => key <= sentAt);
    if (sent.length === 0) return;
    this.#sending = this.#sending.filter(({ key }) => key > sentAt);
    for (const { id } of sent) this.#tracer.mark(id, "send", sentAt);
    this.#drawing.push(...this.#tracer.echo(this, times.arrivedAt - performance.timeOrigin));
  }
}
