import { createPersistedStore } from "@sigo/state";
import { useState, type FocusEvent } from "react";
import { z } from "zod";

import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";

/** After this many times the person knows the way back (TerminalKeyboardAccess board). */
const TIMES = 3;

export const terminalLeftStore = createPersistedStore({
  key: { name: "sigo:terminal-left-notices", medium: "localStorage", retention: "device" },
  storage: localPreferenceStorage,
  schema: z.number().int().min(0).max(TIMES),
  defaultValue: 0,
  decode: Number,
  encode: String,
  register: true,
});

/** Whether to say how to get back into the terminal that the person just left with the keyboard. */
export function useTerminalLeft() {
  const [left, setLeft] = useState(false);
  return {
    left,
    onFocus: ({ currentTarget, relatedTarget }: FocusEvent<HTMLElement>) => {
      const fromInput =
        relatedTarget instanceof HTMLTextAreaElement &&
        currentTarget.parentElement?.contains(relatedTarget);
      // A click also passes here on its way to the input.
      if (!fromInput || !currentTarget.matches(":focus-visible")) return;
      const shown = terminalLeftStore.getState();
      if (shown >= TIMES) return;
      setLeft(true);
      try {
        terminalLeftStore.setState(shown + 1);
      } catch {
        // Without storage it shows again after a reload.
      }
    },
    onBlur: () => setLeft(false),
  };
}
