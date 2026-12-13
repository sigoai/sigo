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
 * The PTY size a controlling phone asks for (decision 0129 section 6, stories 28 and 30). In the normal screen neither
 * the keyboard nor the message box growing above one line resizes the PTY: the grid keeps the resting rows, measured
 * with the keyboard down and the message box at one line, so agent output does not re-wrap and other viewers keep their
 * size; the viewport is bottom-aligned instead. In a full-screen program (alternate screen) the PTY fits the space
 * above the input rows. Width changes (rotation, split, font size) always follow the layout; when no resting size is
 * known for the new width, the visible layout is used.
 */
export function keyboardFitGrid(options: {
  layout: TerminalGrid | undefined;
  resting: TerminalGrid | undefined;
  alternateScreen: boolean;
}): TerminalGrid | undefined {
  const { layout, resting, alternateScreen } = options;
  if (!layout || alternateScreen || resting?.cols !== layout.cols) return layout;
  return resting.rows > layout.rows ? resting : layout;
}

/**
 * `layout` is the grid that fits the terminal frame right now; `restLayout` the grid that would fit it with the message
 * box at one line (defaults to `layout`). Returns the grid to request for the PTY and whether it is taller than the
 * frame (the viewport is then bottom-aligned).
 */
export function useKeyboardFitGrid(
  layout: TerminalGrid | undefined,
  alternateScreen: boolean,
  restLayout: TerminalGrid | undefined = layout,
) {
  const keyboardUp = useSoftKeyboardUp();
  const [resting, setResting] = useState<TerminalGrid>();
  // Remember the layout seen with the keyboard down (state adjusted during render, not in an effect).
  if (
    !keyboardUp &&
    restLayout &&
    (resting?.cols !== restLayout.cols || resting.rows !== restLayout.rows)
  )
    setResting(restLayout);
  const grid = keyboardFitGrid({
    layout,
    resting: keyboardUp ? resting : (restLayout ?? resting),
    alternateScreen,
  });
  return {
    grid,
    bottomAligned: grid !== undefined && layout !== undefined && grid.rows > layout.rows,
  };
}
