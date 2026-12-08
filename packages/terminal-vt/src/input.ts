// Main-thread key encoding (ADR-0028, SIGO-285): the input layer encodes semantic key events into program bytes on the main thread,
// reading modes from the screen SAB (cursor keys, keypad application mode, kitty keyboard flags) without cross-thread waiting.
// Uses libghostty-vt's key encoder (a small separate main-thread instance of the same wasm, without a terminal), keeping legacy terminal host encoding rules (SIGO-295 removed).
// React-free, WebAssembly-only.

import { MOUSE_FUNCTIONS, mouseEncoderFor, type MouseEncoder, type MouseExports } from "./mouse.ts";
import { bindWasmExports } from "./wasm-exports.ts";

export type { MouseEncoder, MouseInput, MouseModes } from "./mouse.ts";

/** Semantic key input: W3C `KeyboardEvent.code`, modifier bits (Shift 1, Ctrl 2, Alt 4, Super 8, CapsLock 16, NumLock 32),
 * text produced by the key, and unshifted codepoint (0 or omitted = infer from US layout). */
export interface KeyInput {
  readonly action: "press" | "repeat" | "release";
  readonly code: string;
  readonly mods: number;
  readonly text?: string | undefined;
  readonly unshifted?: number | undefined;
}

/** Terminal modes needed for encoding (read from screen SAB info). */
export interface KeyModes {
  /** DECCKM (mode 1). */
  readonly cursorKeys: boolean;
  /** DECNKM (mode 66). */
  readonly keypad: boolean;
  /** Kitty keyboard flags on the active screen. */
  readonly kittyFlags: number;
  /** xterm modifyOtherKeys level 2 (info.keyFlags); defaults to off. */
  readonly modifyOtherKeys2?: boolean;
  /** DEC 1036 (Alt sends ESC prefix); defaults to on (Ghostty default). */
  readonly altEscPrefix?: boolean;
  /** DECBKM (mode 67): Backspace sends BS (0x08); defaults to off (sends DEL). */
  readonly backarrow?: boolean;
  /** DEC 1035 (disable keypad application mode when NumLock is on); defaults to on (Ghostty default). */
  readonly ignoreKeypadWithNumlock?: boolean;
}

export interface KeyEncoder {
  /** Encode a key event per `modes`; returns empty array when no output is produced (e.g. key release in legacy mode). */
  encode(input: KeyInput, modes: KeyModes): Uint8Array;
}

// W3C code; index + 1 = GhosttyKey enum value (matches include/ghostty/vt/key/event.h at pinned commit; 0 is Unidentified).
const KEY_CODES: readonly string[] = [
  "Backquote",
  "Backslash",
  "BracketLeft",
  "BracketRight",
  "Comma",
  "Digit0",
  "Digit1",
  "Digit2",
  "Digit3",
  "Digit4",
  "Digit5",
  "Digit6",
  "Digit7",
  "Digit8",
  "Digit9",
  "Equal",
  "IntlBackslash",
  "IntlRo",
  "IntlYen",
  "KeyA",
  "KeyB",
  "KeyC",
  "KeyD",
  "KeyE",
  "KeyF",
  "KeyG",
  "KeyH",
  "KeyI",
  "KeyJ",
  "KeyK",
  "KeyL",
  "KeyM",
  "KeyN",
  "KeyO",
  "KeyP",
  "KeyQ",
  "KeyR",
  "KeyS",
  "KeyT",
  "KeyU",
  "KeyV",
  "KeyW",
  "KeyX",
  "KeyY",
  "KeyZ",
  "Minus",
  "Period",
  "Quote",
  "Semicolon",
  "Slash",
  "AltLeft",
  "AltRight",
  "Backspace",
  "CapsLock",
  "ContextMenu",
  "ControlLeft",
  "ControlRight",
  "Enter",
  "MetaLeft",
  "MetaRight",
  "ShiftLeft",
  "ShiftRight",
  "Space",
  "Tab",
  "Convert",
  "KanaMode",
  "NonConvert",
  "Delete",
  "End",
  "Help",
  "Home",
  "Insert",
  "PageDown",
  "PageUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "NumLock",
  "Numpad0",
  "Numpad1",
  "Numpad2",
  "Numpad3",
  "Numpad4",
  "Numpad5",
  "Numpad6",
  "Numpad7",
  "Numpad8",
  "Numpad9",
  "NumpadAdd",
  "NumpadBackspace",
  "NumpadClear",
  "NumpadClearEntry",
  "NumpadComma",
  "NumpadDecimal",
  "NumpadDivide",
  "NumpadEnter",
  "NumpadEqual",
  "NumpadMemoryAdd",
  "NumpadMemoryClear",
  "NumpadMemoryRecall",
  "NumpadMemoryStore",
  "NumpadMemorySubtract",
  "NumpadMultiply",
  "NumpadParenLeft",
  "NumpadParenRight",
  "NumpadSubtract",
  "NumpadSeparator",
  "NumpadUp",
  "NumpadDown",
  "NumpadRight",
  "NumpadLeft",
  "NumpadBegin",
  "NumpadHome",
  "NumpadEnd",
  "NumpadInsert",
  "NumpadDelete",
  "NumpadPageUp",
  "NumpadPageDown",
  "Escape",
  "F1",
  "F2",
  "F3",
  "F4",
  "F5",
  "F6",
  "F7",
  "F8",
  "F9",
  "F10",
  "F11",
  "F12",
  "F13",
  "F14",
  "F15",
  "F16",
  "F17",
  "F18",
  "F19",
  "F20",
  "F21",
  "F22",
  "F23",
  "F24",
  "F25",
  "Fn",
  "FnLock",
  "PrintScreen",
  "ScrollLock",
  "Pause",
  "BrowserBack",
  "BrowserFavorites",
  "BrowserForward",
  "BrowserHome",
  "BrowserRefresh",
  "BrowserSearch",
  "BrowserStop",
  "Eject",
  "LaunchApp1",
  "LaunchApp2",
  "LaunchMail",
  "MediaPlayPause",
  "MediaSelect",
  "MediaStop",
  "MediaTrackNext",
  "MediaTrackPrevious",
  "Power",
  "Sleep",
  "AudioVolumeDown",
  "AudioVolumeMute",
  "AudioVolumeUp",
  "WakeUp",
  "Copy",
  "Cut",
  "Paste",
];
const KEYS: ReadonlyMap<string, number> = new Map(
  KEY_CODES.map((code, index) => [code, index + 1]),
);

const US_PUNCTUATION: Readonly<Record<string, string>> = {
  Semicolon: ";",
  Space: " ",
  Quote: "'",
  Comma: ",",
  Backquote: "`",
  Period: ".",
  Slash: "/",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Tab: "\t",
};

/** Unshifted codepoint in US layout (matches Ghostty `Key.codepoint()`); kitty protocol and Ctrl combos rely on it to identify letter keys. */
export function usCodepoint(code: string): number {
  const punctuation = US_PUNCTUATION[code];
  if (punctuation) return punctuation.charCodeAt(0);
  const letter = /^Key([A-Z])$/.exec(code)?.[1];
  if (letter) return letter.toLowerCase().charCodeAt(0);
  const digit = /^(?:Digit|Numpad)([0-9])$/.exec(code)?.[1];
  return digit ? digit.charCodeAt(0) : 0;
}

const OPT = {
  cursorKeyApplication: 0,
  keypadKeyApplication: 1,
  ignoreKeypadWithNumlock: 2,
  altEscPrefix: 3,
  modifyOtherKeys2: 4,
  kittyFlags: 5,
  optionAsAlt: 6,
  backarrow: 7,
} as const;
const ACTIONS = { release: 0, press: 1, repeat: 2 } as const;
const MODS_MASK = 0x3f;
const SCRATCH_BYTES = 256;

interface InputExports extends MouseExports {
  readonly memory: WebAssembly.Memory;
  ghostty_wasm_alloc(len: number): number;
  ghostty_wasm_free(ptr: number, len: number): void;
  ghostty_key_encoder_new(allocator: number, out: number): number;
  ghostty_key_encoder_setopt(encoder: number, option: number, value: number): void;
  ghostty_key_encoder_encode(
    encoder: number,
    event: number,
    buf: number,
    len: number,
    written: number,
  ): number;
  ghostty_key_event_new(allocator: number, out: number): number;
  ghostty_key_event_set_action(event: number, action: number): void;
  ghostty_key_event_set_key(event: number, key: number): void;
  ghostty_key_event_set_mods(event: number, mods: number): void;
  ghostty_key_event_set_consumed_mods(event: number, mods: number): void;
  ghostty_key_event_set_composing(event: number, composing: number): void;
  ghostty_key_event_set_utf8(event: number, ptr: number, len: number): void;
  ghostty_key_event_set_unshifted_codepoint(event: number, codepoint: number): void;
}

const FUNCTIONS = [
  "ghostty_wasm_alloc",
  "ghostty_wasm_free",
  "ghostty_key_encoder_new",
  "ghostty_key_encoder_setopt",
  "ghostty_key_encoder_encode",
  "ghostty_key_event_new",
  "ghostty_key_event_set_action",
  "ghostty_key_event_set_key",
  "ghostty_key_event_set_mods",
  "ghostty_key_event_set_consumed_mods",
  "ghostty_key_event_set_composing",
  "ghostty_key_event_set_utf8",
  "ghostty_key_event_set_unshifted_codepoint",
  ...MOUSE_FUNCTIONS,
] as const;

const textEncoder = new TextEncoder();

/** Main-thread input encoders: key and mouse reporting share one wasm instance. */
export interface InputEncoders {
  readonly keys: KeyEncoder;
  readonly mouse: MouseEncoder;
}

/** Instantiate an encoding-only wasm instance on the main thread (module compiled by caller, shared with the parser worker). */
export async function createInputEncoders(module: WebAssembly.Module): Promise<InputEncoders> {
  const wasm = bindWasmExports<InputExports>(
    (await WebAssembly.instantiate(module, {})).exports,
    FUNCTIONS,
  );
  const slot = wasm.ghostty_wasm_alloc(8);
  return { keys: keyEncoderFor(wasm, slot), mouse: mouseEncoderFor(wasm, slot) };
}

/** Use when only key encoding is needed (same rules as {@link createInputEncoders}). */
export async function createKeyEncoder(module: WebAssembly.Module): Promise<KeyEncoder> {
  return (await createInputEncoders(module)).keys;
}

function keyEncoderFor(wasm: InputExports, slot: number): KeyEncoder {
  const handle = (create: (out: number) => number) => {
    if (create(slot) !== 0) throw new Error("Failed to create key encoder.");
    return new DataView(wasm.memory.buffer).getUint32(slot, true);
  };
  const encoder = handle((out) => wasm.ghostty_key_encoder_new(0, out));
  const event = handle((out) => wasm.ghostty_key_event_new(0, out));
  const option = wasm.ghostty_wasm_alloc(4);
  const written = wasm.ghostty_wasm_alloc(4);
  let scratch = wasm.ghostty_wasm_alloc(SCRATCH_BYTES);
  let scratchBytes = SCRATCH_BYTES;

  const setopt = (name: number, value: number, bytes: 1 | 4) => {
    const view = new DataView(wasm.memory.buffer);
    if (bytes === 1) view.setUint8(option, value);
    else view.setInt32(option, value, true);
    wasm.ghostty_key_encoder_setopt(encoder, name, option);
  };

  const ensure = (bytes: number) => {
    if (bytes <= scratchBytes) return;
    wasm.ghostty_wasm_free(scratch, scratchBytes);
    scratchBytes = Math.max(bytes, scratchBytes * 2);
    scratch = wasm.ghostty_wasm_alloc(scratchBytes);
  };

  return {
    encode(input, modes) {
      setopt(OPT.cursorKeyApplication, modes.cursorKeys ? 1 : 0, 1);
      setopt(OPT.keypadKeyApplication, modes.keypad ? 1 : 0, 1);
      setopt(OPT.ignoreKeypadWithNumlock, modes.ignoreKeypadWithNumlock === false ? 0 : 1, 1);
      // DEC 1036 defaults to on (Ghostty mode default).
      setopt(OPT.altEscPrefix, modes.altEscPrefix === false ? 0 : 1, 1);
      setopt(OPT.modifyOtherKeys2, modes.modifyOtherKeys2 ? 1 : 0, 1);
      setopt(OPT.backarrow, modes.backarrow ? 1 : 0, 1);
      setopt(OPT.kittyFlags, modes.kittyFlags & 0xff, 1);
      // Treat Option as Alt (matching legacy host): skip browser-composed Option text so Alt always sends ESC prefix.
      setopt(OPT.optionAsAlt, 1, 4);
      const text = textEncoder.encode(input.text ?? "");
      // Place text in the second half of scratch; reserve the first half for output.
      ensure(text.byteLength * 2 + SCRATCH_BYTES);
      const half = scratchBytes >>> 1;
      new Uint8Array(wasm.memory.buffer, scratch + half, text.byteLength).set(text);
      wasm.ghostty_key_event_set_action(event, ACTIONS[input.action]);
      wasm.ghostty_key_event_set_key(event, KEYS.get(input.code) ?? 0);
      wasm.ghostty_key_event_set_mods(event, input.mods & MODS_MASK);
      wasm.ghostty_key_event_set_consumed_mods(event, 0);
      wasm.ghostty_key_event_set_composing(event, 0);
      wasm.ghostty_key_event_set_utf8(event, scratch + half, text.byteLength);
      wasm.ghostty_key_event_set_unshifted_codepoint(
        event,
        input.unshifted || usCodepoint(input.code),
      );
      const result = wasm.ghostty_key_encoder_encode(encoder, event, scratch, half, written);
      const length = new DataView(wasm.memory.buffer).getUint32(written, true);
      wasm.ghostty_key_event_set_utf8(event, 0, 0);
      // Half the scratch buffer (>=128 bytes) holds any key sequence; treat encoding failure as no output.
      if (result !== 0) return new Uint8Array(0);
      return new Uint8Array(wasm.memory.buffer, scratch, length).slice();
    },
  };
}
