// View loop and visibility (ADR-0015 / SIGO-192): schedule redraws on the next frame, advancing scroll easing before drawing each frame;
// pause frames when hidden and redraw when shown.
export interface LoopHooks {
  disposed(): boolean;
  /** Advance scroll easing each frame. */
  step(now: number): void;
  /** Push input box and interaction layers to the renderer each frame. */
  draw(): void;
  setReaderVisible(visible: boolean): void;
}

export class ViewLoop {
  readonly #hooks: LoopHooks;
  #handle: number | undefined;
  #visible = true;

  constructor(hooks: LoopHooks) {
    this.#hooks = hooks;
  }

  get visible(): boolean {
    return this.#visible;
  }

  /** Schedule a redraw frame; no-op when hidden, already scheduled, or disposed. */
  request(): void {
    if (!this.#visible || this.#handle !== undefined || this.#hooks.disposed()) return;
    this.#handle = requestAnimationFrame((now) => {
      this.#handle = undefined;
      this.#hooks.step(now);
      this.#hooks.draw();
    });
  }

  cancel(): void {
    if (this.#handle === undefined) return;
    cancelAnimationFrame(this.#handle);
    this.#handle = undefined;
  }

  setVisible(visible: boolean): void {
    if (visible === this.#visible) return;
    this.#visible = visible;
    this.#hooks.setReaderVisible(visible);
    if (visible) this.request();
    else this.cancel();
  }
}
