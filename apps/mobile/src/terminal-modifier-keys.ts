import { useRef, useState, type RefObject } from "react";

import {
  encodeTerminalArrow,
  encodeTerminalKey,
  nextModifiers,
  NO_TERMINAL_MODIFIERS,
  type TerminalArrowDirection,
  type TerminalKeyDefinition,
  type TerminalModes,
  type TerminalModifiers,
} from "./ui/index.ts";

/**
 * Ctrl and Alt of the key bar (decision 0200): a tap locks them for one key, wherever that key comes from: the bar, the
 * arrow pad or the system keyboard. Keys of the bar and the pad are encoded here with the program's current modes; the
 * native terminal view applies the lock to what is typed, where it also sees text an IME is still composing.
 */
export function useTerminalModifierKeys({
  latestModes,
  sendPanelKeys,
}: {
  readonly latestModes: RefObject<TerminalModes>;
  readonly sendPanelKeys: (bytes: readonly number[]) => void;
}) {
  const [modifiers, setModifiers] = useState<TerminalModifiers>(NO_TERMINAL_MODIFIERS);
  // Hold-to-repeat and fast taps send several keys between two renders.
  const locked = useRef<TerminalModifiers>(NO_TERMINAL_MODIFIERS);

  function lock(next: TerminalModifiers) {
    locked.current = next;
    setModifiers(next);
  }

  function pressKey(key: TerminalKeyDefinition) {
    const current = locked.current;
    const bytes = encodeTerminalKey(key, current, latestModes.current);
    lock(nextModifiers(key, current));
    if (bytes.length > 0) sendPanelKeys(bytes);
  }

  function pressArrow(direction: TerminalArrowDirection) {
    const bytes = encodeTerminalArrow(direction, locked.current, latestModes.current);
    lock(NO_TERMINAL_MODIFIERS);
    sendPanelKeys(bytes);
  }

  /** The native terminal view used the lock for a typed key. */
  function release() {
    lock(NO_TERMINAL_MODIFIERS);
  }

  return { modifiers, pressKey, pressArrow, release };
}
