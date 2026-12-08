// Gate rules for program OSC 52 clipboard writes (SIGO-193), React-free. Host parses OSC 52 and delivers clipboard frames (ADR-0017);
// this decides whether to write: only allow when the user is viewing and focusing this terminal (pane input focused, window foreground, pane visible),
// preventing background panes or programs in other windows from writing to the clipboard. Oversized content is dropped whole (never truncated). Reads (OSC 52 `?`) are never allowed: Host does not reply.

/** Per-write limit (characters): matches the 1 MiB byte cap on the Host side. */
export const MAX_TERMINAL_CLIPBOARD_TEXT = 1_000_000;

export interface TerminalClipboardContext {
  /** This pane's terminal input has focus. */
  readonly paneFocused: boolean;
  /** Window is in the foreground (`document.hasFocus()`). */
  readonly windowFocused: boolean;
  /** Pane is visible (not a hidden view kept alive in the background). */
  readonly visible: boolean;
}

/** Returns the text to write when allowed, or undefined otherwise. */
export function terminalClipboardWrite(
  text: string,
  { paneFocused, windowFocused, visible }: TerminalClipboardContext,
): string | undefined {
  if (!paneFocused || !windowFocused || !visible) return undefined;
  if (!text || text.length > MAX_TERMINAL_CLIPBOARD_TEXT) return undefined;
  return text;
}
