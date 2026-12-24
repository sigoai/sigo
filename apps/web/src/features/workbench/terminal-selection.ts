import type { TerminalSelection as SelectionRules } from "@sigo/terminal-engine/bindings";

/** A cell by its line, counted from the oldest line this browser ever had. */
export interface TerminalCell {
  readonly line: number;
  readonly col: number;
}

/** Whole lines as the parser packs them. `top` is the first one. */
export interface PackedLines {
  readonly top: number;
  readonly cols: number;
  readonly cells: Uint32Array;
  readonly extras: Uint32Array;
}

/** Reads lines from the terminal's Worker. Lines that were dropped are left out. */
export interface LineSource {
  /** `whole` adds the rows before and after that continue the first and the last line. */
  lines(first: number, last: number, whole?: boolean): Promise<PackedLines>;
}

export type SelectionUnit = "character" | "rectangle" | "word" | "line";

type Rules = Pick<
  SelectionRules,
  "begin" | "selectAround" | "extend" | "finish" | "clear" | "rows" | "text" | "visible" | "free"
>;

/** A word or line press whose text is still on its way. */
interface WaitingPress {
  extendTo?: TerminalCell;
  released: boolean;
}

/**
 * The selected text of one terminal. The rules are Desktop's; this class waits for the lines, which
 * only the Worker has, and keeps what the pointer does in the meantime.
 */
export class TerminalSelection {
  readonly #rules: Rules;
  readonly #source: LineSource;
  readonly #changed: () => void;
  #waiting: WaitingPress | undefined;
  /** Ends when the word or line of the last press is selected. */
  #selecting: Promise<void> | undefined;

  constructor(options: { rules: Rules; source: LineSource; changed: () => void }) {
    this.#rules = options.rules;
    this.#source = options.source;
    this.#changed = options.changed;
  }

  press(cell: TerminalCell, unit: SelectionUnit): void {
    this.#waiting = undefined;
    if (unit === "word" || unit === "line") {
      this.#selecting = this.#selectAround(cell, unit);
      return;
    }
    this.#rules.begin(cell.line, cell.col, unit === "rectangle");
    this.#changed();
  }

  async #selectAround(cell: TerminalCell, unit: "word" | "line"): Promise<void> {
    const press: WaitingPress = { released: false };
    this.#waiting = press;
    const { line, col } = cell;
    const found = await this.#source.lines(line, line, true).catch(() => undefined);
    // Another press, or the end of the terminal, came first.
    if (this.#waiting !== press) return;
    this.#waiting = undefined;
    if (!found) return;
    const { top, cols, cells, extras } = found;
    this.#rules.selectAround(unit, line, col, top, cols, cells, extras);
    if (press.extendTo) this.#rules.extend(press.extendTo.line, press.extendTo.col);
    if (press.released) this.#rules.finish();
    this.#changed();
  }

  extend(cell: TerminalCell): void {
    if (this.#waiting) {
      this.#waiting.extendTo = cell;
      return;
    }
    this.#rules.extend(cell.line, cell.col);
    this.#changed();
  }

  /** The button is up. A press that did not move selects nothing. */
  release(): void {
    if (this.#waiting) {
      this.#waiting.released = true;
      return;
    }
    this.#rules.finish();
    this.#changed();
  }

  clear(): void {
    this.#waiting = undefined;
    if (this.#rules.clear()) this.#changed();
  }

  get empty(): boolean {
    return this.#rules.rows() === undefined;
  }

  /** The visible part, for `TerminalRenderer.setSelection`. */
  visible(top: number, rows: number, cols: number): Uint16Array {
    return this.#rules.visible(top, rows, cols);
  }

  /** The selected text, or `undefined` when nothing is selected. */
  text(): Promise<string> | undefined {
    // The user can copy before the lines of a double click arrive.
    if (this.#waiting) return this.#selecting?.then(() => this.text() ?? "");
    const rows = this.#rules.rows();
    const [first, last] = rows ?? [];
    if (first === undefined || last === undefined) return undefined;
    return this.#source
      .lines(first, last)
      .then(({ top, cols, cells, extras }) => this.#rules.text(top, cols, cells, extras));
  }

  dispose(): void {
    this.#waiting = undefined;
    this.#rules.free();
  }
}
