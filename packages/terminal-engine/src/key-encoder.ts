// Ghostty's key encoder, read against a live terminal like `KeyEncoder::encode_for_terminal` in
// crates/sigo-vt, so both clients send the same bytes for the same key.
import type { VtExports } from "./vt-wasm.ts";

/** One key press. Keys outside a chord carry the text they type. */
export interface KeyPress {
  /** The key as Ghostty names it; `physicalKey` in `./bindings` maps a `KeyboardEvent.code`. */
  readonly key: number;
  /** The character of the key on a US layout; 0 when it has none. */
  readonly codepoint: number;
  /** Shift 1, Control 2, Alt 4, Command 8. */
  readonly mods: number;
  readonly repeat: boolean;
  readonly text: string;
}

/** What the program asked for that changes how text and shortcuts are sent. */
export interface InputModes {
  readonly bracketedPaste: boolean;
  readonly kittyFlags: number;
}

// From include/ghostty/vt/key/{event,encoder}.h, terminal.h and modes.h at the pinned commit.
const ACTION = { press: 1, repeat: 2 } as const;
const OPTION_MACOS_OPTION_AS_ALT = 6;
const OPTION_AS_ALT_BOTH = 1;
const DATA_KITTY_KEYBOARD_FLAGS = 8;
const DATA_MODE = 37;
const MODE_BRACKETED_PASTE = 2004;

/** Longer than any key sequence. The text of one key press takes the rest of the buffer. */
const OUTPUT_BYTES = 256;
const TEXT_BYTES = 256;

const encoder = new TextEncoder();

export class KeyEncoder {
  readonly #x: VtExports;
  readonly #encoder: number;
  readonly #event: number;
  /** One 4-byte slot for values passed by pointer, then the output, then the text. */
  readonly #slot: number;

  constructor(x: VtExports) {
    this.#x = x;
    this.#slot = x.ghostty_wasm_alloc(4 + OUTPUT_BYTES + TEXT_BYTES);
    if (this.#slot === 0) throw new Error("Insufficient wasm memory.");
    this.#encoder = this.#handle(x.ghostty_key_encoder_new(0, this.#slot));
    this.#event = this.#handle(x.ghostty_key_event_new(0, this.#slot));
  }

  #handle(result: number): number {
    if (result !== 0) throw new Error("The key encoder could not be created.");
    return this.#view().getUint32(0, true);
  }

  #view(): DataView {
    return new DataView(this.#x.memory.buffer, this.#slot);
  }

  /** The bytes of `press` for the program in `terminal`; empty when the key sends nothing. */
  encode(terminal: number, press: KeyPress): Uint8Array<ArrayBuffer> {
    const x = this.#x;
    const output = this.#slot + 4;
    const text = output + OUTPUT_BYTES;
    x.ghostty_key_encoder_setopt_from_terminal(this.#encoder, terminal);
    this.#view().setInt32(0, OPTION_AS_ALT_BOTH, true);
    x.ghostty_key_encoder_setopt(this.#encoder, OPTION_MACOS_OPTION_AS_ALT, this.#slot);
    const { written: length } = encoder.encodeInto(
      press.text,
      new Uint8Array(x.memory.buffer, text, TEXT_BYTES),
    );
    x.ghostty_key_event_set_action(this.#event, press.repeat ? ACTION.repeat : ACTION.press);
    x.ghostty_key_event_set_key(this.#event, press.key);
    x.ghostty_key_event_set_mods(this.#event, press.mods);
    x.ghostty_key_event_set_utf8(this.#event, text, length);
    x.ghostty_key_event_set_unshifted_codepoint(this.#event, press.codepoint);
    const result = x.ghostty_key_encoder_encode(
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

  modes(terminal: number): InputModes {
    const view = this.#view();
    view.setUint8(0, 0);
    this.#x.ghostty_terminal_get(terminal, DATA_KITTY_KEYBOARD_FLAGS, this.#slot);
    const kittyFlags = view.getUint8(0);
    // GhosttyTerminalModeConfig: the mode, then its value.
    view.setUint16(0, MODE_BRACKETED_PASTE, true);
    view.setUint8(2, 0);
    this.#x.ghostty_terminal_get(terminal, DATA_MODE, this.#slot);
    return { bracketedPaste: view.getUint8(2) !== 0, kittyFlags };
  }
}
