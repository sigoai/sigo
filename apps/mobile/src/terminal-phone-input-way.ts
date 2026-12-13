import * as Haptics from "expo-haptics";
import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import type { TextInputInstance } from "react-native";

import { useHardwareKeyboard } from "./hardware-keyboard.ts";
import type { TerminalDraftTarget } from "./terminal-drafts.ts";
import { useTerminalInputWay, type TerminalInputWay } from "./terminal-input-way.ts";

// The phone terminal's way of typing as the page uses it (decisions 0128 section 1, 0129 sections 3 and 5): which
// surface takes the system keyboard, the input switch, and moving focus so the keyboard follows a switch instead of
// closing. iPad keeps its split layout and never enters direct typing here.

/** Light tap on every switch; a device without haptics switches silently. */
function switchFeedback(): void {
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
}

export interface PhoneInputWay {
  readonly way: TerminalInputWay;
  /** Phone direct typing: the native terminal view takes the system keyboard. */
  readonly directTyping: boolean;
  /**
   * The terminal keeps the keyboard until the message box has taken focus, so switching back does not drop it.
   * Ended by `endHandoff` (message box focused) or after 500 ms.
   */
  readonly handoff: boolean;
  readonly endHandoff: () => void;
  /** Ref for the message box input, focused after a switch back to it. */
  readonly messageBox: RefObject<TextInputInstance | null>;
  /** Input switch: remembered per pane; the keyboard stays up. */
  readonly switchInputWay: () => void;
  /** After `Insert without Enter`: the user finishes the line in the terminal's own line editor. */
  readonly enterDirectTyping: () => void;
  /** Reports whether the pane shows a full-screen program (alternate screen). */
  readonly observeScreen: (alternate: boolean) => void;
}

export function usePhoneInputWay({
  target,
  tablet,
  focusTerminal,
}: {
  target: TerminalDraftTarget;
  tablet: boolean;
  /** Moves focus (and the system keyboard) into the native terminal view. */
  focusTerminal: () => void;
}): PhoneInputWay {
  const hardwareKeyboard = useHardwareKeyboard();
  const { way, choose, observeScreen } = useTerminalInputWay(target, { hardwareKeyboard });
  const directTyping = !tablet && way === "directTyping";
  const messageBox = useRef<TextInputInstance>(null);
  /** Set by a switch so the way switched to takes focus and the keyboard stays up. */
  const focusAfterSwitch = useRef(false);
  const [handoff, setHandoff] = useState(false);

  function switchTo(next: TerminalInputWay) {
    switchFeedback();
    if (next === "messageBox") setHandoff(true);
    focusAfterSwitch.current = true;
    choose(next);
  }

  const focusSwitched = useEffectEvent(() => {
    if (!focusAfterSwitch.current) return;
    focusAfterSwitch.current = false;
    if (directTyping) focusTerminal();
    else messageBox.current?.focus();
  });
  // Move focus to the way switched to, so the system keyboard moves with it instead of closing.
  useEffect(() => focusSwitched(), [directTyping]);

  useEffect(() => {
    if (!handoff) return;
    // The message box normally reports focus at once; never leave the terminal editable behind it for long.
    const timer = setTimeout(() => setHandoff(false), 500);
    return () => clearTimeout(timer);
  }, [handoff]);

  return {
    way,
    directTyping,
    handoff,
    endHandoff: () => setHandoff(false),
    messageBox,
    switchInputWay: () => switchTo(directTyping ? "messageBox" : "directTyping"),
    enterDirectTyping: () => {
      if (directTyping || tablet) return;
      switchTo("directTyping");
    },
    observeScreen,
  };
}
