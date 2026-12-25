import { useKeyedStore } from "@sigo/state/react";
import { useRef, type RefObject } from "react";
import type { TextInputInstance } from "react-native";

import type { TerminalDraftTarget } from "./terminal-drafts.ts";
import { useSoftKeyboardUp } from "./terminal-keyboard-fit.ts";
import { terminalMessageBoxes } from "./terminal-message-box-state.ts";
import type { TerminalSurface } from "./terminal-observer-surface.ts";
import { inputPaneKey, terminalInputPane } from "./terminal-pane-key.ts";

// Who has the system keyboard on the terminal page (decision 0200): the terminal itself, or the message box while it is
// open. The two buttons beside the key bar are the only way to change it.

export interface TerminalInputSurface {
  readonly messageBoxOpen: boolean;
  /** Whether the system keyboard is up. */
  readonly keyboardUp: boolean;
  readonly messageBox: RefObject<TextInputInstance | null>;
  readonly toggleMessageBox: () => void;
  readonly closeMessageBox: () => void;
  readonly toggleKeyboard: () => void;
}

/**
 * The keyboard button raises the keyboard for the message box when it is open and for the terminal otherwise. Opening
 * and closing the message box both put the keyboard away; it closes on its own once its draft has been sent.
 */
export function useTerminalInputSurface({
  target,
  terminal,
}: {
  target: TerminalDraftTarget;
  /** The native terminal view, which takes the system keyboard itself. */
  terminal: RefObject<TerminalSurface | null>;
}): TerminalInputSurface {
  const messageBoxOpen =
    useKeyedStore(
      terminalMessageBoxes.byPane,
      inputPaneKey(terminalInputPane(target)),
      (pane) => pane !== undefined,
    ) ?? false;
  const keyboardUp = useSoftKeyboardUp();
  const messageBox = useRef<TextInputInstance>(null);

  function dismissKeyboard() {
    messageBox.current?.blur();
    void terminal.current?.blurObservedInput().catch(() => undefined);
  }

  function setMessageBoxOpen(open: boolean) {
    dismissKeyboard();
    terminalMessageBoxes.setOpen(target, open);
  }

  return {
    messageBoxOpen,
    keyboardUp,
    messageBox,
    toggleMessageBox: () => setMessageBoxOpen(!messageBoxOpen),
    closeMessageBox: () => setMessageBoxOpen(false),
    toggleKeyboard() {
      if (keyboardUp) dismissKeyboard();
      else if (messageBoxOpen) messageBox.current?.focus();
      else void terminal.current?.focusObservedInput().catch(() => false);
    },
  };
}
