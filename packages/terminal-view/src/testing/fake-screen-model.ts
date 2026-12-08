// Minimal external screen model stub (shared by SIGO-179 / 182 view tests).
import type { ExternalTerminalModel, TerminalCell, TerminalModelColors } from "../index.ts";

/** Minimal stub: one screen of cells, `R` uses palette slot 1 (red), and records received theme colors. */
export class FakeScreenModel implements ExternalTerminalModel {
  colors: TerminalModelColors[] = [];
  text: string[] = ["R", "", "", "", ""];
  applicationCursor: boolean = false;
  #dirty = true;
  readonly cols: number = 20;
  kittyKeyboardFlags: number = 0;
  history: number = 0;
  /** Cursor position (mutable by tests to simulate cursor movement on a new frame). */
  cursor: { x: number; y: number; visible: boolean } = { x: 0, y: 4, visible: false };

  setColors(colors: TerminalModelColors): void {
    this.colors.push(colors);
    this.#dirty = true;
  }

  #cell(char: string | undefined): TerminalCell {
    const red = this.colors.at(-1)?.palette?.[1] ?? 0;
    return {
      codepoint: char ? (char.codePointAt(0) ?? 0) : 0,
      fg_r: (red >> 16) & 0xff,
      fg_g: (red >> 8) & 0xff,
      fg_b: red & 0xff,
      bg_r: 0,
      bg_g: 0,
      bg_b: 0,
      flags: 0,
      width: 1,
      hyperlink_id: 0,
      grapheme_len: 0,
    };
  }

  write(): void {
    throw new Error("Model does not parse VT");
  }
  resize(): void {}
  free(): void {}
  update(): void {}
  getLine(y: number): TerminalCell[] | null {
    const row = this.text[y];
    if (row === undefined) return null;
    return Array.from({ length: 20 }, (_, x) => this.#cell(row[x]));
  }
  getViewport(): TerminalCell[] {
    return this.text.flatMap((_, y) => this.getLine(y) ?? []);
  }
  getCursor(): { x: number; y: number; visible: boolean } {
    return this.cursor;
  }
  getDimensions(): { cols: number; rows: number } {
    return { cols: 20, rows: 5 };
  }
  isRowDirty(): boolean {
    return this.#dirty;
  }
  needsFullRedraw(): boolean {
    return this.#dirty;
  }
  clearDirty(): void {
    this.#dirty = false;
  }
  markDirty(): void {
    this.#dirty = true;
  }
  getGraphemeString(row: number, col: number): string {
    return this.text[row]?.[col] ?? "";
  }
  getScrollbackLength(): number {
    return this.history;
  }
  getScrollbackLine(offset: number): TerminalCell[] | null {
    return offset < this.history ? (this.getLine(0) ?? null) : null;
  }
  getScrollbackGraphemeString(): string {
    return "";
  }
  isAlternateScreen(): boolean {
    return false;
  }
  hasBracketedPaste(): boolean {
    return false;
  }
  getMode(mode: number): boolean {
    return mode === 1 && this.applicationCursor;
  }
  readResponse(): null {
    return null;
  }
}
