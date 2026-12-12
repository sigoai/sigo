// Terminal screen and input modes, as reported by the native terminal view (expo-libghostty `onTerminalModes`).
//
// The native parser owns these modes, so they stay correct when the device connects while a full-screen program is
// already running (decision 0129 section 5). The view reports once after the first write and then on every change.
//
// - alternateScreen: a full-screen program (vim, less, htop) switched to the alternate screen.
// - bracketedPaste: mode 2004; pasted text should be wrapped in `ESC [ 200 ~` ... `ESC [ 201 ~`.
// - applicationCursorKeys: DECCKM (`ESC [ ? 1 h`); plain arrow keys use SS3 (`ESC O A`) instead of CSI (`ESC [ A`).
// - kittyKeyboardFlags: current kitty keyboard protocol flags; 0 means disabled. When enabled, Ctrl / Alt + Tab,
//   Enter, Esc, and Backspace use CSI-u encoding instead of legacy ESC prefixes or control characters.

import { z } from "zod";

const terminalModesSchema = z.object({
  alternateScreen: z.boolean(),
  bracketedPaste: z.boolean(),
  applicationCursorKeys: z.boolean(),
  kittyKeyboardFlags: z.int().min(0).max(255),
});

export type TerminalModes = z.infer<typeof terminalModesSchema>;

export const DEFAULT_TERMINAL_MODES: TerminalModes = {
  alternateScreen: false,
  bracketedPaste: false,
  applicationCursorKeys: false,
  kittyKeyboardFlags: 0,
};

/** Validates a native `onTerminalModes` payload; undefined when the view sent something else. */
export function decodeTerminalModes(payload: unknown): TerminalModes | undefined {
  const parsed = terminalModesSchema.safeParse(payload);
  return parsed.success ? parsed.data : undefined;
}
