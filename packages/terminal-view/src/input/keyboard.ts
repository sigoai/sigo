import type { TerminalKeyEvent, TerminalOptionKey } from "../view-api.ts";

// Non-composition keys -> semantic keys, handed off to the host for encoding (SIGO-186, ADR-0013).

/** Physical keys recognized by the view (KeyboardEvent.code -> Ghostty Key numeric value, matching libghostty-vt key/event.h order; used only to check recognition). */
const KEY_BY_CODE: Readonly<Record<string, number>> = {
  KeyA: 20,
  KeyB: 21,
  KeyC: 22,
  KeyD: 23,
  KeyE: 24,
  KeyF: 25,
  KeyG: 26,
  KeyH: 27,
  KeyI: 28,
  KeyJ: 29,
  KeyK: 30,
  KeyL: 31,
  KeyM: 32,
  KeyN: 33,
  KeyO: 34,
  KeyP: 35,
  KeyQ: 36,
  KeyR: 37,
  KeyS: 38,
  KeyT: 39,
  KeyU: 40,
  KeyV: 41,
  KeyW: 42,
  KeyX: 43,
  KeyY: 44,
  KeyZ: 45,
  Digit1: 7,
  Digit2: 8,
  Digit3: 9,
  Digit4: 10,
  Digit5: 11,
  Digit6: 12,
  Digit7: 13,
  Digit8: 14,
  Digit9: 15,
  Digit0: 6,
  Enter: 58,
  AltLeft: 51,
  AltRight: 52,
  ControlLeft: 56,
  ControlRight: 57,
  ShiftLeft: 61,
  ShiftRight: 62,
  Escape: 120,
  Backspace: 53,
  Tab: 64,
  Space: 63,
  Minus: 46,
  Equal: 16,
  BracketLeft: 3,
  BracketRight: 4,
  Backslash: 2,
  Semicolon: 49,
  Quote: 48,
  Backquote: 1,
  Comma: 5,
  Period: 47,
  Slash: 50,
  CapsLock: 54,
  F1: 121,
  F2: 122,
  F3: 123,
  F4: 124,
  F5: 125,
  F6: 126,
  F7: 127,
  F8: 128,
  F9: 129,
  F10: 130,
  F11: 131,
  F12: 132,
  PrintScreen: 147,
  ScrollLock: 148,
  Pause: 149,
  Insert: 72,
  Home: 71,
  PageUp: 74,
  Delete: 68,
  End: 69,
  PageDown: 73,
  ArrowRight: 77,
  ArrowLeft: 76,
  ArrowDown: 75,
  ArrowUp: 78,
  NumLock: 79,
  NumpadDivide: 96,
  NumpadMultiply: 104,
  NumpadSubtract: 107,
  NumpadAdd: 90,
  NumpadEnter: 97,
  Numpad1: 81,
  Numpad2: 82,
  Numpad3: 83,
  Numpad4: 84,
  Numpad5: 85,
  Numpad6: 86,
  Numpad7: 87,
  Numpad8: 88,
  Numpad9: 89,
  Numpad0: 80,
  NumpadDecimal: 95,
  IntlBackslash: 17,
  ContextMenu: 55,
  F13: 133,
  F14: 134,
  F15: 135,
  F16: 136,
  F17: 137,
  F18: 138,
  F19: 139,
  F20: 140,
  F21: 141,
  F22: 142,
  F23: 143,
  F24: 144,
};

const MODS = { shift: 1, ctrl: 2, alt: 4, super: 8 } as const;

export function shortcutMods(event: KeyboardEvent): number {
  let mods = 0;
  if (event.shiftKey) mods |= MODS.shift;
  if (event.ctrlKey) mods |= MODS.ctrl;
  if (event.altKey) mods |= MODS.alt;
  if (event.metaKey) mods |= MODS.super;
  return mods;
}

/** Single-character key without Ctrl / Alt / Meta: send the character directly (including uppercase and symbols after Shift). */
function isPrintable(event: KeyboardEvent): boolean {
  if (event.ctrlKey || event.altKey || event.metaKey) return false;
  const { key } = event;
  // Single code point: BMP characters have length 1; supplementary plane characters (surrogate pairs) have length 2.
  return key.length === 1 || (key.length === 2 && (key.codePointAt(0) ?? 0) > 0xffff);
}

/**
 * Keys handed over to the browser or host: Cmd combinations (workbench shortcuts, Cmd+C/Cmd+V copy/paste)
 * and Ctrl+V (Windows/Linux paste, handled by the paste event). Returning null means the view ignores it.
 */
function isHostKey(event: KeyboardEvent): boolean {
  if (event.metaKey) return true;
  return event.ctrlKey && !event.altKey && event.key.toLowerCase() === "v";
}

/** Modifier bitflags for semantic keys (matching libghostty-vt `GhosttyMods`). */
const SEMANTIC_MODS = { capsLock: 16, numLock: 32 } as const;

export function terminalKeyMods(event: KeyboardEvent, textChord: boolean): number {
  let mods = shortcutMods(event);
  // Shift may also participate in AltGr or native Option text production. Clear text-producing modifiers so the encoder still encodes the text.
  if (textChord) mods &= ~(MODS.shift | MODS.ctrl | MODS.alt);
  if (event.getModifierState("CapsLock")) mods |= SEMANTIC_MODS.capsLock;
  if (event.getModifierState("NumLock")) mods |= SEMANTIC_MODS.numLock;
  return mods;
}

export function isStandaloneModifier(code: string): boolean {
  return /^(?:Shift|Control|Alt)(?:Left|Right)$/.test(code);
}

/** Printable characters produced by AltGr or suspect Ctrl+Alt are always preserved as text. */
export function isTerminalTextChord(event: KeyboardEvent): boolean {
  if (event.metaKey) return false;
  if (!(event.getModifierState("AltGraph") || (event.ctrlKey && event.altKey))) return false;
  return isPrintableCharacter(event.key);
}

export function isNativeOptionText(event: KeyboardEvent): boolean {
  return (
    navigator.platform.startsWith("Mac") &&
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.getModifierState("AltGraph") &&
    isPrintableCharacter(event.key)
  );
}

function isPrintableCharacter(key: string): boolean {
  const codepoint = singleCodepoint(key);
  return codepoint !== undefined && codepoint >= 32 && (codepoint < 127 || codepoint > 159);
}

/** Single-code-point key (BMP length 1, supplementary plane length 2). */
function singleCodepoint(key: string): number | undefined {
  const codepoint = key.codePointAt(0);
  if (codepoint === undefined) return undefined;
  return key.length === (codepoint > 0xffff ? 2 : 1) ? codepoint : undefined;
}

/**
 * Unshifted code point of this key (for the kitty protocol). Only provided when inferable from `key`:
 * Alt is not held (macOS Option alters characters), and either Shift is not held or it is a letter
 * (use lowercase for Shift-uppercased letters). Others (e.g. `!` from Shift+1) are left to the encoder's US layout fallback.
 */
function unshiftedOf(event: KeyboardEvent): number | undefined {
  if (event.altKey) return undefined;
  const codepoint = singleCodepoint(event.key);
  if (codepoint === undefined) return undefined;
  const lower = event.key.toLowerCase();
  if (event.shiftKey && lower === event.key) return undefined;
  return lower.codePointAt(0);
}

/**
 * Convert a keydown event into a semantic key (SIGO-186, encoded by the host); returns null if the view does not handle it.
 * Cmd chords and Ctrl+V are left to the host; printable characters and text-producing key chords keep their actual glyph.
 */
export function keyEventOf(
  event: KeyboardEvent,
  action: "press" | "repeat",
  allowHostKey: boolean,
  textChord: boolean,
  optionKey?: TerminalOptionKey,
): TerminalKeyEvent | null {
  if (event.key === "Dead" || event.key === "Process") return null;
  if (!allowHostKey && isHostKey(event)) return null;
  const code = event.code || "Unidentified";
  const mods = terminalKeyMods(event, textChord);
  if (event.getModifierState("AltGraph") && !textChord) return null;
  if (optionKey) return { action, code, mods, ...optionKey };
  let text: string | undefined;
  if (textChord || isPrintable(event) || isNativeOptionText(event)) text = event.key;
  else if (KEY_BY_CODE[code] === undefined) return null;
  else if (event.key.length === 1 && event.key.charCodeAt(0) < 128) text = event.key;
  const unshifted = textChord
    ? singleCodepoint(event.key)
    : // Physical KeyV may map to another character in the active layout. Keep the actual code point so the encoder does not treat it as V by US position.
      text === undefined && !allowHostKey && !(event.ctrlKey && code === "KeyV")
      ? undefined
      : unshiftedOf(event);
  return {
    action,
    code,
    mods,
    ...(text !== undefined && { text }),
    ...(unshifted !== undefined && { unshifted }),
  };
}
