// Key definitions and byte encodings for the mobile terminal key bar (IOSTerminal board, decision 0015).
//
// The board only shows page 1 (esc / ctrl / alt / tab / shift-tab); this implementation adds control and symbol pages for a 3-page, 18-key layout.
// Each page has 6 keycaps plus the arrow control, totaling 18 slots. Keys only send bytes accepted by the terminal: control characters, CSI arrows,
// and plain printable UTF-8 characters; no new protocol is added and no TUI state is simulated locally.
//
// Modifiers act as one-shot locks: tapping Ctrl / Alt highlights the key, applies it to the next key press, then releases; tapping again cancels.
// When DECCKM or the kitty keyboard protocol is active, arrow keys / modified functional keys switch encodings based on modes mirrored from PTY output by TerminalModeTracker.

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
  /** Repeats while held (backspace). */
  readonly repeat?: boolean;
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

/** Page 1 follows the board; page 2 has common control combos; page 3 has common shell / TUI symbols. */
export const TERMINAL_KEY_PAGES: readonly TerminalKeyPage[] = [
  {
    id: "common",
    keys: [
      { id: "escape", glyph: "esc", label: "Send Esc", bytes: [ESC] },
      { id: "control", glyph: "ctrl", label: "Ctrl modifier", bytes: [], modifier: "ctrl" },
      { id: "alternate", glyph: "alt", label: "Alt modifier", bytes: [], modifier: "alt" },
      { id: "tab", glyph: "tab", label: "Send Tab", bytes: [0x09] },
      {
        id: "shift-tab",
        glyph: "⇧tab",
        label: "Send Shift Tab",
        bytes: [ESC, LEFT_BRACKET, 0x5a],
      },
      { id: "backspace", glyph: "del", label: "Send Backspace", bytes: [0x7f], repeat: true },
    ],
  },
  {
    id: "control",
    keys: [
      { id: "ctrl-c", glyph: "⌃C", label: "Send Control C", bytes: [0x03], control: true },
      { id: "ctrl-d", glyph: "⌃D", label: "Send Control D", bytes: [0x04], control: true },
      { id: "ctrl-z", glyph: "⌃Z", label: "Send Control Z", bytes: [0x1a], control: true },
      { id: "ctrl-l", glyph: "⌃L", label: "Send Control L", bytes: [0x0c], control: true },
      { id: "ctrl-r", glyph: "⌃R", label: "Send Control R", bytes: [0x12], control: true },
      { id: "ctrl-u", glyph: "⌃U", label: "Send Control U", bytes: [0x15], control: true },
    ],
  },
  {
    id: "symbols",
    keys: [
      { id: "pipe", glyph: "|", label: "Send |", bytes: [0x7c] },
      { id: "tilde", glyph: "~", label: "Send ~", bytes: [0x7e] },
      { id: "slash", glyph: "/", label: "Send /", bytes: [0x2f] },
      { id: "dash", glyph: "-", label: "Send -", bytes: [0x2d] },
      { id: "underscore", glyph: "_", label: "Send _", bytes: [0x5f] },
      { id: "backslash", glyph: "\\", label: "Send \\", bytes: [0x5c] },
    ],
  },
];

/** Arrow pad is a fixed control shared across all pages instead of being repeated per page. */
export const TERMINAL_ARROW_DEFAULTS = ["up", "down", "left", "right"] as const;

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

/**
 * Key definition -> actual bytes sent.
 *
 * - Alt prepends ESC (`ESC + key`) by terminal convention.
 * - Ctrl sends BS (0x08) for Backspace and leaves pre-Ctrl combos and Esc / Tab / Enter unchanged; symbols have no standard control code and keep their raw bytes.
 * - Modifier keys themselves produce no bytes.
 */
export function encodeTerminalKey(
  key: TerminalKeyDefinition,
  modifiers: TerminalModifiers,
  modes: TerminalModes = DEFAULT_TERMINAL_MODES,
): readonly number[] {
  if (key.modifier !== undefined) return [];
  const kitty = modes.kittyKeyboardFlags > 0;
  const functional = kittyKeycode(key);
  if (kitty && functional !== undefined) {
    const modifier = kittyModifier(key, modifiers);
    if (modifier > 1) return csiU(functional, modifier);
  }
  const bytes = [...key.bytes];
  if (modifiers.ctrl && !key.control && key.id === "backspace" && bytes.length === 1) {
    bytes[0] = 0x08;
  }
  return modifiers.alt ? [ESC, ...bytes] : bytes;
}

/** Keycodes for Tab / Enter / Esc / Backspace in the kitty protocol; other keys (symbols, pre-combined control keys) are excluded. */
function kittyKeycode(key: TerminalKeyDefinition): number | undefined {
  switch (key.id) {
    case "tab":
    case "shift-tab":
      return 9;
    case "enter":
      return 13;
    case "escape":
      return 27;
    case "backspace":
      return 127;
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

function csiU(keycode: number, modifier: number): readonly number[] {
  const text = `\x1b[${String(keycode)};${String(modifier)}u`;
  return Array.from({ length: text.length }, (_, index) => text.charCodeAt(index));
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
  const modifier = modifiers.ctrl && modifiers.alt ? 7 : modifiers.ctrl ? 5 : modifiers.alt ? 3 : 0;
  if (modifier === 0) {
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
  return { ctrl: false, alt: false };
}
