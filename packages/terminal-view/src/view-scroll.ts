// View scrollback position (SIGO-181 / SIGO-192): integer row offset, sub-line fraction, and line/page wheel easing.
// Position is always measured in rows from the bottom; changes propagate back to the view via callbacks (pointer layer, screen-reader layer, redraw, and scroll event).

/** Easing time constant (ms): each frame advances 1 - e^(-dt/tau) of remaining distance. */
const SMOOTH_TAU_MS = 50;
/** Minimum meaningful offset between lines (rows): smaller fractions snap to whole lines to avoid pushing an extra history row. */
const FRACTION_EPSILON = 0.001;

export interface ScrollHooks {
  /** Current model history line count (0 when view is disposed). */
  scrollbackLength(): number;
  /** Integer row offset changed. */
  offsetChanged(): void;
  /** Only sub-line fraction changed (integer row unchanged). */
  fractionChanged(): void;
  /** Request another frame (sub-line fraction changed or easing not finished). */
  requestRender(): void;
}

export class ScrollPosition {
  readonly #hooks: ScrollHooks;
  #offset = 0;
  /** Sub-line scroll (SIGO-192): fractional rows scrolled up beyond `#offset` (0 <= fraction < 1). */
  #fraction = 0;
  /** Easing target (rows, in `offset + fraction` units); null when no animation is active. */
  #target: number | null = null;
  #clock = 0;
  /** Model history line count at last follow (shifts viewport down by new lines while scrolled back). */
  #knownScrollback = 0;

  constructor(hooks: ScrollHooks) {
    this.#hooks = hooks;
  }

  get offset(): number {
    return this.#offset;
  }

  get fraction(): number {
    return this.#fraction;
  }

  /** Whether currently scrolled back into history (not at bottom). */
  get scrolledBack(): boolean {
    return this.#offset > 0 || this.#fraction > 0;
  }

  /** Stop easing. */
  stop(): void {
    this.#target = null;
  }

  /** Model history grew (SIGO-181): shift viewport down by newly added lines while scrolled back to stay on the same content. */
  followScrollback(after: number): void {
    const grown = Math.max(0, after - this.#knownScrollback);
    if (this.scrolledBack) {
      this.setOffset(this.#offset + grown, true);
      if (this.#target !== null) this.#target += grown;
    }
    this.#knownScrollback = after;
  }

  /** Integer scroll position; keeps sub-line fraction when `keepFraction` is true (shifting viewport on history growth), otherwise snaps to whole lines. */
  setOffset(offset: number, keepFraction = false): void {
    const scrollback = this.#hooks.scrollbackLength();
    const next = Math.max(0, Math.min(scrollback, offset));
    const fraction = keepFraction && next < scrollback ? this.#fraction : 0;
    if (fraction !== this.#fraction) {
      this.#fraction = fraction;
      this.#hooks.requestRender();
    }
    if (next === this.#offset) return;
    this.#offset = next;
    this.#hooks.offsetChanged();
  }

  /** Smooth scroll position (rows from bottom, including sub-line fraction; SIGO-192). */
  #position(): number {
    return this.#offset + this.#fraction;
  }

  #setPosition(position: number) {
    const scrollback = this.#hooks.scrollbackLength();
    const clamped = Math.max(0, Math.min(scrollback, position));
    let offset = Math.floor(clamped);
    let fraction = clamped - offset;
    if (fraction < FRACTION_EPSILON) fraction = 0;
    else if (fraction > 1 - FRACTION_EPSILON) {
      offset += 1;
      fraction = 0;
    }
    if (offset >= scrollback) fraction = 0;
    this.setOffset(offset);
    if (fraction !== this.#fraction) {
      this.#fraction = fraction;
      this.#hooks.fractionChanged();
    }
  }

  /** Scroll by a distance (rows, positive scrolls into history): pixel deltas track directly, line/page deltas ease. */
  scrollBy(rows: number, animate: boolean): void {
    if (!animate) {
      this.#target = null;
      this.#setPosition(this.#position() + rows);
      return;
    }
    const scrollback = this.#hooks.scrollbackLength();
    const base = this.#target ?? this.#position();
    this.#target = Math.max(0, Math.min(scrollback, base + rows));
    this.#clock = performance.now();
    this.#hooks.requestRender();
  }

  /** Advance easing each frame; stop upon arrival. */
  step(now: number): void {
    const target = this.#target;
    if (target === null) return;
    const dt = Math.max(0, now - this.#clock);
    this.#clock = now;
    const position = this.#position();
    const remaining = target - position;
    const next =
      Math.abs(remaining) < 0.01
        ? target
        : position + remaining * (1 - Math.exp(-dt / SMOOTH_TAU_MS));
    this.#setPosition(next);
    if (next === target) this.#target = null;
    else this.#hooks.requestRender();
  }
}
