import {
  isWebHostKey,
  matchesTerminalEntry,
  matchesTerminalExit,
  TERMINAL_ENTRY,
  webKeyboardHost,
} from "@sigo/keymap";
import { useLayoutEffect, useState, type KeyboardEvent, type RefObject } from "react";

import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import {
  effectiveTerminalExit,
  useTerminalKeyboardCalibration,
} from "../settings/terminal-keyboard-preferences.ts";
import {
  canRunShortcut,
  consumeFocusKey,
  isApple,
  isForwardedHostKey,
  registerTerminalComposition,
} from "./shortcuts.ts";
import type { ViewerConnection } from "./terminal-session-types.ts";

const browserKeyboardHost = webKeyboardHost(navigator.userAgent);

export function useTerminalKeyboardAccess(
  connection: RefObject<ViewerConnection | null>,
  viewport: RefObject<HTMLDivElement | null>,
  visible: boolean,
  viewing: boolean,
  inputOnly = false,
) {
  const desktop = !!useDesktopBridge();
  const calibration = useTerminalKeyboardCalibration(desktop ? "desktop" : "web");
  // Click the terminal to start typing just like Herdr App: exit key calibration is no longer required first, though a calibrated exit key still returns focus to the output region.
  const exit = effectiveTerminalExit(calibration);
  const enabled = visible;
  const [inputActive, setInputActive] = useState(false);
  useLayoutEffect(() => {
    connection.current?.terminal?.setInputEnabled(enabled);
  }, [connection, enabled]);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (element)
      return registerTerminalComposition(
        element,
        () => connection.current?.terminal?.isComposing() ?? false,
        () => connection.current?.terminal?.hasFocus() ?? false,
        (event) => {
          const terminal = connection.current?.terminal;
          if (!terminal || terminal.getSelection()) return false;
          return terminal.tapKey(event, { enhancedOnly: true });
        },
      );
  }, [connection, viewport]);

  function enter() {
    if (enabled && viewing) connection.current?.terminal?.focus();
  }

  function focusOutput() {
    const output = viewport.current;
    if (!output || output.closest("[hidden], [inert]")) return;
    connection.current?.terminal?.cancelComposition();
    output.focus({ preventScroll: true });
  }

  function onKeyDownCapture(event: KeyboardEvent<HTMLDivElement>) {
    if (
      !desktop &&
      visible &&
      event.target === event.currentTarget &&
      document.activeElement === event.currentTarget &&
      event.key === TERMINAL_ENTRY &&
      event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      // The pane menu lives in the card header; walk up from the output region to find its card.
      const trigger = viewport.current
        ?.closest("[data-slot='pane-card']")
        ?.querySelector<HTMLButtonElement>(
          "button[data-pane-menu]:not(:disabled):not([aria-disabled=true])",
        );
      if (
        trigger &&
        trigger.getClientRects().length > 0 &&
        !trigger.closest("[hidden], [inert], [aria-hidden=true]") &&
        consumeFocusKey(event.nativeEvent)
      ) {
        event.stopPropagation();
        trigger.focus({ preventScroll: true });
        return;
      }
    }
    const terminal = connection.current?.terminal;
    if (!terminal || !enabled || !viewing) return;
    const enterInput = event.target === event.currentTarget && matchesTerminalEntry(event);
    const exitInput =
      !inputOnly && !!exit && terminal.hasFocus() && matchesTerminalExit(event, exit);
    if (
      terminal.hasFocus() &&
      canRunShortcut(event.nativeEvent) &&
      ((!desktop &&
        (!event.repeat || ["KeyC", "KeyV"].includes(event.code)) &&
        isWebHostKey(event.nativeEvent, isApple, browserKeyboardHost)) ||
        (desktop &&
          !isApple &&
          !isForwardedHostKey(event.nativeEvent) &&
          event.ctrlKey &&
          event.shiftKey &&
          !event.altKey &&
          !event.metaKey &&
          ["c", "v"].includes(event.key.toLowerCase())))
    ) {
      event.stopPropagation();
      return;
    }
    if ((!enterInput && !exitInput) || !consumeFocusKey(event.nativeEvent)) return;
    event.stopPropagation();
    if (enterInput) enter();
    else focusOutput();
  }

  return {
    enabled,
    desktop,
    inputActive: enabled && inputActive,
    enter,
    focusOutput,
    viewportHandlers: {
      onKeyDownCapture,
      onFocusCapture: () => setInputActive(connection.current?.terminal?.hasFocus() ?? false),
      onBlurCapture: () => setInputActive(false),
    },
  };
}
