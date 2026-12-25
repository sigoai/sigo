// Key definitions and byte encodings for the mobile terminal key bar (IOSTerminal board, decision 0200).
//
// Keys only send bytes accepted by the terminal: control characters, CSI / SS3 sequences and printable characters; no
// new protocol is added and no TUI state is simulated locally.
//
// Modifiers are one-shot locks: tapping Ctrl or Alt highlights the key, applies it to the next key (from the key bar,
// the arrow pad or the system keyboard), then releases; tapping it again cancels. When DECCKM or the kitty keyboard
// protocol is active, the encodings follow the modes the native terminal view reports.

import { DEFAULT_TERMINAL_MODES, type TerminalModes } from "./terminalModes.ts";

export type TerminalModifier = "ctrl" | "alt";
export type TerminalArrowDirection = "up" | "down" | "left" | "right";

export interface TerminalKeyDefinition {
  readonly id: string;
  /** Keycap glyph. */
  readonly glyph: string;
  /** Accessibility label; describes the action when the glyph is ambiguous. */
  readonly label: string;
  /** Base bytes; empty for modifier keys. */
  readonly bytes: readonly number[];
  /** Modifier key: toggles lock state only without sending bytes directly. */
  readonly modifier?: TerminalModifier;
  /** Opens the arrow pad instead of sending bytes. */
  readonly arrows?: boolean;
  /** Repeats while held. */
  readonly repeat?: boolean;
  /** Final byte of a cursor-style key (Home, End): `CSI H`, `SS3 H` under DECCKM, `CSI 1 ; m H` with modifiers. */
  readonly cursor?: string;
  /** Number of a tilde-style key (Page Up is 5): `CSI 5 ~`, `CSI 5 ; m ~` with modifiers. */
  readonly tilde?: number;
  /** Base bytes already include Ctrl (e.g. Ctrl+C combos); Ctrl lock does not double-apply. */
  readonly control?: boolean;
}

export interface TerminalKeyPage {
  readonly id: string;
  readonly keys: readonly TerminalKeyDefinition[];
}

const ESC = 0x1b;
const LEFT_BRACKET = 0x5b;
const SEMICOLON = 0x3b;

/** `CSI <params> <final>` as bytes. */
function csi(body: string): readonly number[] {
  return [ESC, LEFT_BRACKET, ...Array.from(body, (char) => char.charCodeAt(0))];
}

/**
 * The three pages of the key bar (decision 0200): keys a phone keyboard does not have, common control combinations,
 * then moving around. The arrows sit on page 1 behind one key (`TerminalArrowPad`).
 */
export const TERMINAL_KEY_PAGES: readonly TerminalKeyPage[] = [
  {
    id: "common",
    keys: [
      { id: "escape", glyph: "esc", label: "Escape", bytes: [ESC] },
      { id: "control", glyph: "ctrl", label: "Control", bytes: [], modifier: "ctrl" },
      { id: "alternate", glyph: "alt", label: "Alt", bytes: [], modifier: "alt" },
      { id: "tab", glyph: "tab", label: "Tab", bytes: [0x09] },
      { id: "shift-tab", glyph: "⇧tab", label: "Shift Tab", bytes: csi("Z") },
      { id: "arrows", glyph: "", label: "Arrows", bytes: [], arrows: true },
    ],
  },
  {
    id: "control",
    keys: [
      { id: "ctrl-c", glyph: "^C", label: "Control C", bytes: [0x03], control: true },
      { id: "ctrl-d", glyph: "^D", label: "Control D", bytes: [0x04], control: true },
      { id: "ctrl-z", glyph: "^Z", label: "Control Z", bytes: [0x1a], control: true },
      { id: "ctrl-l", glyph: "^L", label: "Control L", bytes: [0x0c], control: true },
      { id: "pipe", glyph: "|", label: "Pipe", bytes: [0x7c] },
      { id: "tilde", glyph: "~", label: "Tilde", bytes: [0x7e] },
    ],
  },
  {
    id: "symbols",
    keys: [
      { id: "slash", glyph: "/", label: "Slash", bytes: [0x2f] },
      { id: "dash", glyph: "-", label: "Dash", bytes: [0x2d] },
      { id: "home", glyph: "home", label: "Home", bytes: csi("H"), cursor: "H" },
      { id: "end", glyph: "end", label: "End", bytes: csi("F"), cursor: "F" },
      { id: "page-up", glyph: "pgup", label: "Page up", bytes: csi("5~"), tilde: 5, repeat: true },
      {
        id: "page-down",
        glyph: "pgdn",
        label: "Page down",
        bytes: csi("6~"),
        tilde: 6,
        repeat: true,
      },
    ],
  },
];

/** Dedicated Enter key on the right: sends CR normally; prepends ESC by convention when Alt lock is active. */
export const TERMINAL_ENTER_KEY: TerminalKeyDefinition = {
  id: "enter",
  glyph: "⏎",
  label: "Enter",
  bytes: [0x0d],
};

export interface TerminalModifiers {
  readonly ctrl: boolean;
  readonly alt: boolean;
}

export const NO_TERMINAL_MODIFIERS: TerminalModifiers = { ctrl: false, alt: false };

/**
 * The control character of a printable byte: Ctrl+C is 0x03, Ctrl+/ and Ctrl+- are 0x1f as in xterm. A byte without one
 * (a digit) stays as it is.
 */
function controlByte(byte: number): number {
  if (byte === 0x20) return 0x00;
  if (byte === 0x2d || byte === 0x2f) return 0x1f;
  if (byte === 0x3f) return 0x7f;
  return byte >= 0x40 && byte <= 0x7e ? byte & 0x1f : byte;
}

/** xterm modifier parameter: 1 + alt(2) + ctrl(4). */
function xtermModifier(modifiers: TerminalModifiers): number {
  return 1 + (modifiers.alt ? 2 : 0) + (modifiers.ctrl ? 4 : 0);
}

/**
 * Key definition -> actual bytes sent.
 *
 * - Alt prepends ESC (`ESC + key`) by terminal convention; Ctrl turns a printable key into its control character.
 * - Home, End and the page keys carry modifiers in their own sequence.
 * - Ctrl leaves Esc, Tab, Enter and the ready-made combinations unchanged.
 * - The modifier keys and the arrows key produce no bytes.
 */
export function encodeTerminalKey(
  key: TerminalKeyDefinition,
  modifiers: TerminalModifiers,
  modes: TerminalModes = DEFAULT_TERMINAL_MODES,
): readonly number[] {
  if (key.modifier !== undefined || key.arrows === true) return [];
  const modifier = xtermModifier(modifiers);
  if (key.cursor !== undefined) {
    if (modifier > 1) return csi(`1;${String(modifier)}${key.cursor}`);
    return modes.applicationCursorKeys ? [ESC, 0x4f, key.cursor.charCodeAt(0)] : key.bytes;
  }
  if (key.tilde !== undefined)
    return modifier > 1 ? csi(`${String(key.tilde)};${String(modifier)}~`) : key.bytes;
  const functional = kittyKeycode(key);
  if (modes.kittyKeyboardFlags > 0 && functional !== undefined) {
    const kitty = kittyModifier(key, modifiers);
    if (kitty > 1) return csi(`${String(functional)};${String(kitty)}u`);
  }
  const [only] = key.bytes;
  const bytes =
    modifiers.ctrl && !key.control && key.bytes.length === 1 && only !== undefined && only >= 0x20
      ? [controlByte(only)]
      : key.bytes;
  return modifiers.alt ? [ESC, ...bytes] : bytes;
}

/** Keycodes for Tab / Enter / Esc in the kitty protocol; other keys (symbols, pre-combined control keys) are excluded. */
function kittyKeycode(key: TerminalKeyDefinition): number | undefined {
  switch (key.id) {
    case "tab":
    case "shift-tab":
      return 9;
    case "enter":
      return 13;
    case "escape":
      return 27;
    default:
      return undefined;
  }
}

/** kitty modifier bitmask: 1 + shift(1) / alt(2) / ctrl(4). */
function kittyModifier(key: TerminalKeyDefinition, modifiers: TerminalModifiers): number {
  let bits = 0;
  if (key.id === "shift-tab") bits |= 1;
  if (modifiers.alt) bits |= 2;
  if (modifiers.ctrl) bits |= 4;
  return 1 + bits;
}

/**
 * Arrow direction -> CSI sequence. Plain arrows use `ESC [ A/B/C/D`; modified arrows use xterm `ESC [ 1 ; 5 A`
 * form (5 Ctrl, 3 Alt, 7 Ctrl+Alt).
 */
export function encodeTerminalArrow(
  direction: TerminalArrowDirection,
  modifiers: TerminalModifiers,
  modes: TerminalModes = DEFAULT_TERMINAL_MODES,
): readonly number[] {
  const final = { up: 0x41, down: 0x42, right: 0x43, left: 0x44 }[direction];
  const modifier = xtermModifier(modifiers);
  if (modifier === 1) {
    // DECCKM: application cursor keys use SS3 (ESC O A-D); normal mode uses CSI (ESC [ A-D).
    return modes.applicationCursorKeys ? [ESC, 0x4f, final] : [ESC, LEFT_BRACKET, final];
  }
  return [ESC, LEFT_BRACKET, 0x31, SEMICOLON, 0x30 + modifier, final];
}

/** Next modifier lock state after a key press: modifier keys toggle themselves; other keys consume active locks. */
export function nextModifiers(
  key: TerminalKeyDefinition,
  modifiers: TerminalModifiers,
): TerminalModifiers {
  if (key.modifier === "ctrl") return { ...modifiers, ctrl: !modifiers.ctrl };
  if (key.modifier === "alt") return { ...modifiers, alt: !modifiers.alt };
  return NO_TERMINAL_MODIFIERS;
}
