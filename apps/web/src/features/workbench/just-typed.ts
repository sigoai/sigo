/** How long the page says that another device just typed, as Mobile does. */
const JUST_TYPED_MS = 10_000;

/** Says for a while that another device took over. */
export class JustTyped {
  readonly #changed: (shown: boolean) => void;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(changed: (shown: boolean) => void) {
    this.#changed = changed;
  }

  show(): void {
    this.dispose();
    this.#changed(true);
    this.#timer = setTimeout(() => this.hide(), JUST_TYPED_MS);
  }

  hide(): void {
    this.dispose();
    this.#changed(false);
  }

  dispose(): void {
    clearTimeout(this.#timer);
  }
}
