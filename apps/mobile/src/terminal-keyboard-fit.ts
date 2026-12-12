import type { TerminalGrid } from "@sigo/terminals/contract";
import { useEffect, useState } from "react";
import { Keyboard } from "react-native";

/**
 * Whether the system keyboard is up. Flips on the same event that makes `KeyboardAvoidingView` lay the page out
 * again (`keyboardWill*` on iOS, `keyboardDid*` on Android, which has no `will` events), so the smaller layout is
 * never mistaken for a resting one.
 */
function useSoftKeyboardUp() {
  const [up, setUp] = useState(() => Keyboard.isVisible?.() ?? false);
  useEffect(() => {
    const subscriptions = [
      Keyboard.addListener("keyboardWillShow", () => setUp(true)),
      Keyboard.addListener("keyboardDidShow", () => setUp(true)),
      Keyboard.addListener("keyboardWillHide", () => setUp(false)),
      Keyboard.addListener("keyboardDidHide", () => setUp(false)),
    ];
    return () => {
      for (const subscription of subscriptions) subscription.remove();
    };
  }, []);
  return up;
}

/**
 * The PTY size a controlling phone asks for (decision 0129 section 6). In the normal screen the keyboard and the
 * input rows above it do not resize the PTY: the grid keeps the rows measured with the keyboard down, so agent output
 * does not re-wrap and other viewers keep their size; the viewport is bottom-aligned instead. In a full-screen program
 * (alternate screen) the PTY fits the space above the input rows. Width changes (rotation, split, font size) always
 * follow the layout; when no resting size is known for the new width, the visible layout is used.
 */
export function keyboardFitGrid(options: {
  layout: TerminalGrid | undefined;
  resting: TerminalGrid | undefined;
  keyboardUp: boolean;
  alternateScreen: boolean;
}): TerminalGrid | undefined {
  const { layout, resting, keyboardUp, alternateScreen } = options;
  if (!layout || !keyboardUp || alternateScreen || resting?.cols !== layout.cols) return layout;
  return resting.rows > layout.rows ? resting : layout;
}

/**
 * `layout` is the grid that fits the terminal frame right now. Returns the grid to request for the PTY and whether the
 * keyboard is up (the viewport is then bottom-aligned).
 */
export function useKeyboardFitGrid(layout: TerminalGrid | undefined, alternateScreen: boolean) {
  const keyboardUp = useSoftKeyboardUp();
  const [resting, setResting] = useState<TerminalGrid>();
  // Remember the layout seen with the keyboard down (state adjusted during render, not in an effect).
  if (!keyboardUp && layout && (resting?.cols !== layout.cols || resting.rows !== layout.rows))
    setResting(layout);
  return {
    grid: keyboardFitGrid({ layout, resting, keyboardUp, alternateScreen }),
    keyboardUp,
  };
}
