import type { TerminalGrid } from "@sigo/terminals/contract";
import { useEffect, useState } from "react";
import { Keyboard } from "react-native";

/**
 * Whether the system keyboard is up. Flips on the same event that makes `KeyboardAvoidingView` lay the page out
 * again (`keyboardWill*` on iOS, `keyboardDid*` on Android, which has no `will` events), so the smaller layout is
 * never mistaken for a resting one.
 */
export function useSoftKeyboardUp() {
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
 * The PTY size a controlling phone asks for (decision 0129 section 6). In the normal screen the keyboard does not resize
 * the PTY: the grid keeps the resting rows, measured with the keyboard down, so agent output does not re-wrap and other
 * viewers keep their size; the viewport moves up instead. In a full-screen program (alternate screen) the PTY
 * fits the space the keyboard leaves. Width changes (rotation, split, font size) always follow the layout; when no
 * resting size is known for the new width, the visible layout is used. The message box lies over the terminal and never
 * changes its layout (decision 0200).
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
 * How far a terminal moves up, in points: just enough for its last text and the cursor to stay above the keyboard and
 * above what lies over its end. A short screen, such as a new shell, stays at the top. `contentHeight` is undefined where the
 * device does not report it; the terminal then sits on the bottom edge.
 */
export function keyboardLift(options: {
  height: number;
  frameHeight: number;
  contentHeight: number | undefined;
}): number {
  const { height, frameHeight, contentHeight = height } = options;
  return Math.max(0, Math.min(height, contentHeight) - frameHeight);
}

/**
 * `layout` is the grid that fits the terminal frame right now. Returns the grid to request for the PTY and whether it is
 * taller than the frame (`keyboardLift` then moves it).
 */
export function useKeyboardFitGrid(layout: TerminalGrid | undefined, alternateScreen: boolean) {
  const keyboardUp = useSoftKeyboardUp();
  const [resting, setResting] = useState<TerminalGrid>();
  // Remember the layout seen with the keyboard down (state adjusted during render, not in an effect).
  if (!keyboardUp && layout && (resting?.cols !== layout.cols || resting.rows !== layout.rows))
    setResting(layout);
  const grid = keyboardFitGrid({
    layout,
    resting: keyboardUp ? resting : (layout ?? resting),
    alternateScreen,
  });
  return {
    grid,
    bottomAligned: grid !== undefined && layout !== undefined && grid.rows > layout.rows,
  };
}
