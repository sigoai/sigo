import type { ControlRecord } from "@sigo/terminals/contract";

/** How long the page says that another device just typed, as Mobile does. */
const JUST_TYPED_MS = 10_000;

/** Notices when control goes to somebody else while this pane watches. */
export class JustTyped {
  readonly #changed: (justTyped: boolean) => void;
  /** The last control record of this mount. */
  #record: ControlRecord | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(changed: (justTyped: boolean) => void) {
    this.#changed = changed;
  }

  control(record: ControlRecord): void {
    const last = this.#record;
    this.#record = record;
    if (record.owner !== "other") return this.#hide();
    if (!last || (last.owner === "other" && last.epoch === record.epoch)) return;
    clearTimeout(this.#timer);
    this.#changed(true);
    this.#timer = setTimeout(() => this.#hide(), JUST_TYPED_MS);
  }

  /** Who types while this page is away is unknown until the next mount says it. */
  forget(): void {
    this.#record = undefined;
  }

  dispose(): void {
    clearTimeout(this.#timer);
  }

  #hide(): void {
    clearTimeout(this.#timer);
    this.#changed(false);
  }
}
