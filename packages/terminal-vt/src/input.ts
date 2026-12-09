// Main-thread key encoding (ADR-0047 decision 5): a stateless, table-driven TypeScript port of libghostty-vt's key encoder
// (src/input/key_encode.zig at the pinned commit, as built for wasm32 where no macOS-specific branches apply). The input layer reads
// modes from the screen SAB (`keyModesFromInfo`) and encodes without any wasm instance or cross-thread wait. Byte parity with the
// wasm encoder is pinned by `input-parity.test.ts`. React-free.

import {
  BINDING_MASK,
  FUNCTION_KEYS,
  KITTY_KEYS,
  MOD,
  keyCodepoint,
  xtermModifier,
  type KittyKeyEntry,
} from "./key-tables.ts";
import { mouseEncoder, type MouseEncoder } from "./mouse.ts";

export { encodeMouse, mouseEncoder } from "./mouse.ts";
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

/** Main-thread input encoders (pure TypeScript; no wasm instance). */
export interface InputEncoders {
  readonly keys: KeyEncoder;
  readonly mouse: MouseEncoder;
}

/** Unshifted codepoint in US layout (matches Ghostty `Key.codepoint()` for printable keys); kitty protocol and Ctrl combos rely on it. */
export function usCodepoint(code: string): number {
  if (code.startsWith("Numpad") && !/^Numpad[0-9]$/.test(code)) return 0;
  return keyCodepoint(code) ?? 0;
}

const KITTY = {
  disambiguate: 1,
  reportEvents: 2,
  reportAlternates: 4,
  reportAll: 8,
  reportAssociated: 16,
} as const;

interface KeyEvent {
  readonly action: KeyInput["action"];
  readonly code: string;
  /** All mods (binding + lock bits). */
  readonly mods: number;
  readonly binding: number;
  readonly utf8: Uint8Array;
  readonly codepoints: readonly number[];
  readonly unshifted: number;
}

interface Options {
  readonly cursorKeys: boolean;
  readonly keypad: boolean;
  readonly ignoreKeypadWithNumlock: boolean;
  readonly altEscPrefix: boolean;
  readonly modifyOtherKeys2: boolean;
  readonly backarrow: boolean;
  readonly kittyFlags: number;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const EMPTY = new Uint8Array(0);

function ascii(text: string): Uint8Array {
  return textEncoder.encode(text);
}

function concat(...parts: readonly (Uint8Array | string)[]): Uint8Array {
  const chunks = parts.map((part) => (typeof part === "string" ? ascii(part) : part));
  const out = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** UTF-8 encode one scalar value; undefined for surrogates or values past U+10FFFF (Zig `utf8Encode` errors). */
function utf8Scalar(codepoint: number): Uint8Array | undefined {
  if (codepoint < 0 || codepoint > 0x10ffff || (codepoint >= 0xd800 && codepoint <= 0xdfff))
    return undefined;
  return textEncoder.encode(String.fromCodePoint(codepoint));
}

function isControl(codepoint: number): boolean {
  return codepoint < 0x20 || codepoint === 0x7f;
}

function isControlUtf8(utf8: Uint8Array): boolean {
  return utf8.byteLength === 1 && isControl(utf8[0] ?? 0);
}

function codepointsOf(text: string): number[] {
  const codepoints: number[] = [];
  for (const char of text) codepoints.push(char.codePointAt(0) ?? 0);
  return codepoints;
}

/** Ghostty `ctrlSeq`: the C0 byte for Ctrl+<char>, or undefined. */
function ctrlSeq(event: KeyEvent): number | undefined {
  if ((event.mods & MOD.ctrl) === 0) return undefined;
  let unset = event.mods & BINDING_MASK & ~MOD.alt;
  let char: number;
  if (event.utf8.byteLength === 1) char = event.utf8[0] ?? 0;
  else {
    const codepoint = keyCodepoint(event.code);
    if (codepoint === undefined || codepoint > 0xff || unset !== MOD.ctrl) return undefined;
    char = codepoint;
  }
  const upper = char >= 0x41 && char <= 0x5a;
  if ((unset & MOD.shift) !== 0 && !upper && char !== 0x40) unset &= ~MOD.shift;
  if (upper && event.unshifted > 0 && event.unshifted <= 0xff) char = event.unshifted;
  if (unset !== MOD.ctrl) return undefined;
  return CTRL_BYTES.get(char);
}

const CTRL_BYTES: ReadonlyMap<number, number> = new Map([
  ...(
    [
      [" ", 0],
      ["/", 31],
      ["0", 48],
      ["1", 49],
      ["2", 0],
      ["3", 27],
      ["4", 28],
      ["5", 29],
      ["6", 30],
      ["7", 31],
      ["8", 127],
      ["9", 57],
      ["?", 127],
      ["@", 0],
      ["\\", 28],
      ["]", 29],
      ["^", 30],
      ["_", 31],
      ["~", 30],
    ] as const
  ).map(([char, byte]) => [char.charCodeAt(0), byte] as const),
  // a-z except i, m (sent as CSI u per fixterms).
  ...Array.from({ length: 26 }, (_, index) => [0x61 + index, index + 1] as const).filter(
    ([char]) => char !== 0x69 && char !== 0x6d,
  ),
]);

/** Ghostty `pcStyleFunctionKey`. */
function pcStyleFunctionKey(event: KeyEvent, options: Options): string | undefined {
  const keypadApplication = options.ignoreKeypadWithNumlock ? false : options.keypad;
  for (const entry of FUNCTION_KEYS.get(event.code) ?? []) {
    if (entry.cursor === "normal" && options.cursorKeys) continue;
    if (entry.cursor === "application" && !options.cursorKeys) continue;
    if (entry.keypad === "normal" && keypadApplication) continue;
    if (entry.keypad === "application" && !keypadApplication) continue;
    if (entry.modifyOtherKeys === "set" && options.modifyOtherKeys2) continue;
    if (entry.modifyOtherKeys === "setOther" && !options.modifyOtherKeys2) continue;
    if (entry.mods === 0) {
      if (event.binding !== 0 && !entry.modsEmptyIsAny) continue;
    } else if (entry.mods !== event.binding) continue;
    if (options.backarrow && entry.sequenceDecbkm !== undefined) return entry.sequenceDecbkm;
    return entry.sequence;
  }
  return undefined;
}

function legacyAltPrefix(event: KeyEvent, options: Options): Uint8Array | undefined {
  if ((event.binding & MOD.alt) === 0 || !options.altEscPrefix) return undefined;
  if (event.utf8.byteLength > 0) return concat("\x1b", event.utf8);
  if (event.unshifted <= 0) return undefined;
  const scalar = utf8Scalar(event.unshifted);
  return scalar && concat("\x1b", scalar);
}

/** Ghostty `legacy`: traditional encoding plus xterm modifyOtherKeys and fixterms CSI u. */
function legacy(event: KeyEvent, options: Options): Uint8Array {
  if (event.action === "release") return EMPTY;
  const sequence = pcStyleFunctionKey(event, options);
  if (sequence !== undefined) {
    const textKey = event.code === "Backspace" || event.code === "Enter" || event.code === "Escape";
    if (!textKey || event.utf8.byteLength === 0 || isControlUtf8(event.utf8))
      return ascii(sequence);
    if (event.code === "Backspace") return EMPTY;
  }

  const [codepoint, ...rest] = event.codepoints;
  if (options.modifyOtherKeys2 && codepoint !== undefined && rest.length === 0) {
    const mods = event.binding;
    const modify =
      (codepoint >= 0x40 && codepoint <= 0x7f) || (mods & ~MOD.shift) !== 0 || codepoint === 0x20;
    if (modify && mods !== 0) return ascii(`\x1b[27;${xtermModifier(mods)};${codepoint}~`);
  }

  const ctrl = ctrlSeq(event);
  if (ctrl !== undefined)
    return (event.binding & MOD.alt) !== 0 ? Uint8Array.of(0x1b, ctrl) : Uint8Array.of(ctrl);

  if (event.utf8.byteLength === 0) return legacyAltPrefix(event, options) ?? EMPTY;

  if ((event.mods & MOD.ctrl) !== 0 && codepoint !== undefined && rest.length === 0) {
    const shift = (event.mods & MOD.shift) !== 0;
    const char = codepoint >= 0x41 && codepoint <= 0x5a && shift ? codepoint + 0x20 : codepoint;
    const keepShift = shift && event.unshifted === char;
    // Fixterms CSI u modifier bits: shift 1, alt 2, ctrl 4 (ctrl is always set on this path).
    const csiMods = (keepShift ? 1 : 0) + ((event.mods & MOD.alt) !== 0 ? 2 : 0) + 4;
    return ascii(`\x1b[${char};${csiMods + 1}u`);
  }

  return legacyAltPrefix(event, options) ?? event.utf8;
}

/** Kitty modifier field bits: shift 1, alt 2, ctrl 4, super 8, caps lock 64, num lock 128. */
function kittyMods(mods: number): number {
  return (
    ((mods & MOD.shift) !== 0 ? 1 : 0) |
    ((mods & MOD.alt) !== 0 ? 2 : 0) |
    ((mods & MOD.ctrl) !== 0 ? 4 : 0) |
    ((mods & MOD.super) !== 0 ? 8 : 0) |
    ((mods & MOD.capsLock) !== 0 ? 64 : 0) |
    ((mods & MOD.numLock) !== 0 ? 128 : 0)
  );
}

interface KittySequence {
  readonly key: number;
  readonly final: string;
  readonly mods: number;
  /** 0 none, 1 press, 2 repeat, 3 release. */
  readonly event: number;
  readonly shifted: number | undefined;
  readonly base: number | undefined;
  readonly text: readonly number[];
}

function encodeKitty(seq: KittySequence): Uint8Array {
  const mods = seq.mods + 1;
  if (seq.final !== "u" && seq.final !== "~") {
    if (seq.event !== 0) return ascii(`\x1b[1;${mods}:${seq.event}${seq.final}`);
    if (mods > 1) return ascii(`\x1b[1;${mods}${seq.final}`);
    return ascii(`\x1b[${seq.final}`);
  }
  let out = `\x1b[${seq.key}`;
  if (seq.shifted !== undefined) out += `:${seq.shifted}`;
  if (seq.base !== undefined) out += seq.shifted === undefined ? `::${seq.base}` : `:${seq.base}`;
  let emitPrior = false;
  if (seq.event !== 0 && seq.event !== 1) {
    out += `;${mods}:${seq.event}`;
    emitPrior = true;
  } else if (mods > 1) {
    out += `;${mods}`;
    emitPrior = true;
  }
  let count = 0;
  for (const codepoint of seq.text) {
    if (isControl(codepoint)) continue;
    if (count === 0) out += emitPrior ? ";" : ";;";
    else out += ":";
    out += String(codepoint);
    count += 1;
  }
  return ascii(out + seq.final);
}

/** Ghostty `kitty`: kitty keyboard protocol encoding (flags != 0). */
function kitty(event: KeyEvent, flags: number): Uint8Array {
  const reportAll = (flags & KITTY.reportAll) !== 0;
  const reportEvents = (flags & KITTY.reportEvents) !== 0;
  const textual = event.code === "Enter" || event.code === "Backspace" || event.code === "Tab";
  if (event.action === "release" && (!reportEvents || (!reportAll && textual))) return EMPTY;

  const known = KITTY_KEYS.get(event.code);
  const entry: KittyKeyEntry | undefined =
    known ??
    (event.unshifted > 0 ? { code: event.unshifted, final: "u", modifier: false } : undefined);

  if (
    event.utf8.byteLength > 0 &&
    (event.code === "Enter" || event.code === "Backspace") &&
    !isControlUtf8(event.utf8)
  )
    return event.code === "Backspace" ? EMPTY : event.utf8;

  if (!reportAll) {
    if (event.binding === 0) {
      if (event.code === "Enter") return Uint8Array.of(0x0d);
      if (event.code === "Tab") return Uint8Array.of(0x09);
      if (event.code === "Backspace") return Uint8Array.of(0x7f);
    }
    if (
      event.utf8.byteLength > 0 &&
      event.binding === 0 &&
      event.action !== "release" &&
      !event.codepoints.some(isControl)
    )
      return event.utf8;
  }

  if (!entry) return event.action === "release" ? EMPTY : event.utf8;
  if (entry.modifier && !reportAll) return EMPTY;

  const mods = kittyMods(event.mods);
  let shifted: number | undefined;
  let base: number | undefined;
  if ((flags & KITTY.reportAlternates) !== 0 && !isControl(entry.code)) {
    const [first, second] = event.codepoints;
    const layout = keyCodepoint(event.code);
    if (first !== undefined) {
      if (first !== entry.code && (mods & 1) !== 0) shifted = first;
      if (layout !== undefined && layout !== entry.code && first !== layout && second === undefined)
        base = layout;
    } else if (layout !== undefined && layout !== entry.code) base = layout;
  }
  const eventCode = reportEvents ? { press: 1, repeat: 2, release: 3 }[event.action] : 0;
  // Alt, Ctrl, and Super prevent associated text (alt always counts as Alt off macOS).
  const associated =
    (flags & KITTY.reportAssociated) !== 0 && eventCode !== 3 && (mods & (2 | 4 | 8)) === 0;
  return encodeKitty({
    key: entry.code,
    final: entry.final,
    mods,
    event: eventCode,
    shifted,
    base,
    text: associated ? event.codepoints : [],
  });
}

/** Encode one key event (stateless; same bytes as libghostty-vt's key encoder for these modes). */
export function encodeKey(input: KeyInput, modes: KeyModes): Uint8Array {
  const utf8 = textEncoder.encode(input.text ?? "");
  const mods = input.mods & 0x3f;
  const event: KeyEvent = {
    action: input.action,
    code: input.code,
    mods,
    binding: mods & BINDING_MASK,
    utf8,
    codepoints: codepointsOf(textDecoder.decode(utf8)),
    unshifted: input.unshifted || usCodepoint(input.code),
  };
  const options: Options = {
    cursorKeys: modes.cursorKeys,
    keypad: modes.keypad,
    ignoreKeypadWithNumlock: modes.ignoreKeypadWithNumlock !== false,
    altEscPrefix: modes.altEscPrefix !== false,
    modifyOtherKeys2: modes.modifyOtherKeys2 === true,
    backarrow: modes.backarrow === true,
    kittyFlags: modes.kittyFlags & 0x1f,
  };
  return options.kittyFlags !== 0 ? kitty(event, options.kittyFlags) : legacy(event, options);
}

/** Stateless key encoder object (for callers that take a `KeyEncoder`). */
export const keyEncoder: KeyEncoder = { encode: encodeKey };

/** Main-thread input encoders: both are pure TypeScript and need no wasm module. */
export const inputEncoders: InputEncoders = { keys: keyEncoder, mouse: mouseEncoder };
