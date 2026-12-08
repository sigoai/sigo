// Byte normalization when typing directly into the terminal on an iPad hardware keyboard (expo-libghostty native key handling).
//
// Characters passed by UIKit to ghostty for ctrl chords are already control characters (ctrl-c has characters U+0003),
// which ghostty re-encodes as "unknown key with ctrl" in CSI-u: ctrl-c emits `ESC [ 3 ; 5 u`, ctrl-a emits `ESC [ 1 ; 5 u`.
// Remote programs without kitty keyboard protocol enabled cannot parse this, so restore them to legacy single-byte control characters (0x03, 0x01).
// Only rewrite cases where codepoint < 0x20 and modifier is ctrl-only (5), excluding Tab (9), Enter (13), and Escape (27):
// in kitty protocol those share the same keycodes, and ghostty only emits CSI-u for ctrl+Tab / ctrl+Enter / ctrl+Esc when kitty keyboard protocol is active;
// rewriting them would drop ctrl. All other sequences are left untouched.

const ESC = 0x1b;
const LEFT_BRACKET = 0x5b; // [
const SEMICOLON = 0x3b; // ;
const CTRL = 0x35; // 5
const U = 0x75; // u
const DIGIT_0 = 0x30;
const DIGIT_9 = 0x39;
/** In kitty protocol, Tab, Enter, and Escape keycodes match their control-character values, so these three CSI-u forms are genuine functional chords. */
const FUNCTIONAL_KEYS: ReadonlySet<number> = new Set([0x09, 0x0d, 0x1b]);

/** Read `ESC [ n ; 5 u` at `offset` (one or two digits for n, 0 < n < 32, excluding 9, 13, 27): returns control byte and sequence length on match. */
function ctrlChord(
  bytes: readonly number[],
  offset: number,
): { byte: number; length: number } | undefined {
  if (bytes[offset] !== ESC || bytes[offset + 1] !== LEFT_BRACKET) return;
  let cursor = offset + 2;
  let value = 0;
  while (cursor < offset + 4) {
    const digit = bytes[cursor];
    if (digit === undefined || digit < DIGIT_0 || digit > DIGIT_9) break;
    value = value * 10 + digit - DIGIT_0;
    cursor += 1;
  }
  if (cursor === offset + 2) return;
  if (bytes[cursor] !== SEMICOLON || bytes[cursor + 1] !== CTRL || bytes[cursor + 2] !== U) return;
  if (value <= 0 || value >= 0x20 || FUNCTIONAL_KEYS.has(value)) return;
  return { byte: value, length: cursor + 3 - offset };
}

/** Restore ghostty-misencoded ctrl chords (`ESC [ n ; 5 u`, n < 32 except Tab/Enter/Esc) back to single-byte control characters. */
export function legacyControlKeys(bytes: readonly number[]): number[] {
  const out: number[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    const chord = ctrlChord(bytes, offset);
    if (chord) {
      out.push(chord.byte);
      offset += chord.length;
    } else {
      out.push(bytes[offset] ?? 0);
      offset += 1;
    }
  }
  return out;
}
