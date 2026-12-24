// Ghostty's mouse encoder for one terminal, set up like `MouseEncoder::encode` in crates/sigo-vt, so
// both clients send the same bytes for the same event.
import type { VtExports } from "./vt-wasm.ts";

export const MOUSE_ACTION = { press: 0, release: 1, motion: 2 } as const;
export type MouseAction = (typeof MOUSE_ACTION)[keyof typeof MOUSE_ACTION];

/** One mouse event for the program. Positions are device pixels from the top left cell. */
export interface MouseReport {
  readonly action: MouseAction;
  /** Ghostty's button number: left 1, right 2, middle 3, wheel 4 to 7; 0 for none. */
  readonly button: number;
  /** Shift 1, Control 2, Alt 4, Command 8. */
  readonly mods: number;
  readonly x: number;
  readonly y: number;
}

export interface MouseGrid {
  readonly cols: number;
  readonly rows: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
}

// From include/ghostty/vt/mouse/encoder.h at the pinned commit.
const OPTION = { size: 2, anyButtonPressed: 3, trackLastCell: 4 } as const;
const DATA_MODE = 37;
/** What the program can ask for: which events, then in which format. */
const MOUSE_MODES = [9, 1000, 1002, 1003, 1005, 1006, 1015, 1016] as const;
/** GhosttyMouseEncoderSize: its own size, the screen, the cell, and four paddings. */
const SIZE_WORDS = 9;
/** Longer than any mouse sequence. */
const OUTPUT_BYTES = 128;
const SLOT_BYTES = SIZE_WORDS * 4 + OUTPUT_BYTES;

export class MouseEncoder {
  readonly #x: VtExports;
  readonly #encoder: number;
  readonly #event: number;
  /** Values passed by pointer, then the output. */
  readonly #slot: number;
  /** Setting an option forgets the last cell, so they are set only when one of them changed. */
  #options = "";

  constructor(x: VtExports) {
    this.#x = x;
    this.#slot = x.ghostty_wasm_alloc(SLOT_BYTES);
    if (this.#slot === 0) throw new Error("Insufficient wasm memory.");
    this.#encoder = this.#handle(x.ghostty_mouse_encoder_new(0, this.#slot));
    this.#event = this.#handle(x.ghostty_mouse_event_new(0, this.#slot));
  }

  #handle(result: number): number {
    if (result !== 0) throw new Error("The mouse encoder could not be created.");
    return this.#view().getUint32(0, true);
  }

  #view(): DataView {
    return new DataView(this.#x.memory.buffer, this.#slot);
  }

  #flag(option: number, value: boolean): void {
    this.#view().setUint8(0, value ? 1 : 0);
    this.#x.ghostty_mouse_encoder_setopt(this.#encoder, option, this.#slot);
  }

  #mode(terminal: number, mode: number): boolean {
    // GhosttyTerminalModeConfig: the mode, then its value.
    const view = this.#view();
    view.setUint16(0, mode, true);
    view.setUint8(2, 0);
    this.#x.ghostty_terminal_get(terminal, DATA_MODE, this.#slot);
    return view.getUint8(2) !== 0;
  }

  /** The bytes of `report` for the program in `terminal`; empty when it did not ask for the event. */
  encode(terminal: number, report: MouseReport, grid: MouseGrid): Uint8Array<ArrayBuffer> {
    const x = this.#x;
    const { cols, rows, cellWidth, cellHeight } = grid;
    const pressed = report.button !== 0 && report.action !== MOUSE_ACTION.release;
    const modes = MOUSE_MODES.filter((mode) => this.#mode(terminal, mode));
    const options = [cols, rows, cellWidth, cellHeight, pressed, ...modes].join();
    if (options !== this.#options) {
      this.#options = options;
      x.ghostty_mouse_encoder_setopt_from_terminal(this.#encoder, terminal);
      const size = [SIZE_WORDS * 4, cols * cellWidth, rows * cellHeight, cellWidth, cellHeight];
      const view = this.#view();
      for (let word = 0; word < SIZE_WORDS; word += 1)
        view.setUint32(word * 4, size[word] ?? 0, true);
      x.ghostty_mouse_encoder_setopt(this.#encoder, OPTION.size, this.#slot);
      this.#flag(OPTION.anyButtonPressed, pressed);
      this.#flag(OPTION.trackLastCell, true);
    }

    x.ghostty_mouse_event_set_action(this.#event, report.action);
    if (report.button === 0) x.ghostty_mouse_event_clear_button(this.#event);
    else x.ghostty_mouse_event_set_button(this.#event, report.button);
    x.ghostty_mouse_event_set_mods(this.#event, report.mods);
    const view = this.#view();
    view.setFloat32(0, report.x, true);
    view.setFloat32(4, report.y, true);
    x.ghostty_mouse_event_set_position(this.#event, this.#slot);

    const output = this.#slot + SIZE_WORDS * 4;
    const result = x.ghostty_mouse_encoder_encode(
      this.#encoder,
      this.#event,
      output,
      OUTPUT_BYTES,
      this.#slot,
    );
    if (result !== 0) return new Uint8Array(0);
    const written = this.#view().getUint32(0, true);
    return new Uint8Array(x.memory.buffer, output, written).slice();
  }

  free(): void {
    this.#x.ghostty_mouse_event_free(this.#event);
    this.#x.ghostty_mouse_encoder_free(this.#encoder);
    this.#x.ghostty_wasm_free(this.#slot, SLOT_BYTES);
  }
}
