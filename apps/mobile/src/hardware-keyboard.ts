import { useStore } from "@sigo/state/react";
import { z } from "zod";

import {
  HardwareKeyboardNative,
  type HardwareKeyboardModule,
} from "../modules/hardware-keyboard/index.ts";

// Whether a hardware keyboard is attached (SIGO-719, `modules/hardware-keyboard`). The terminal page feeds it to
// each pane's way of typing: Direct typing while one is attached (decisions 0128 section 3, 0129 section 5).

const changeEvent = z.object({ connected: z.boolean() });
const digitEvent = z.object({ digit: z.int().min(1).max(9) });

/** Read side of a store: `getState()` is whether a keyboard is attached. */
export interface HardwareKeyboardSignal {
  getState(): boolean;
  getInitialState(): boolean;
  subscribe(listener: () => void): () => void;
}

export function createHardwareKeyboardSignal(
  native: HardwareKeyboardModule | null,
): HardwareKeyboardSignal {
  if (!native)
    return {
      getState: () => false,
      getInitialState: () => false,
      subscribe: () => () => undefined,
    };
  const listeners = new Set<() => void>();
  let connected = native.isConnected();
  let subscription: { remove(): void } | undefined;

  const initial = connected;

  return {
    getState: () => connected,
    getInitialState: () => initial,
    subscribe(listener) {
      if (!subscription) {
        connected = native.isConnected();
        subscription = native.addListener("onChange", (event) => {
          const parsed = changeEvent.safeParse(event);
          if (!parsed.success || parsed.data.connected === connected) return;
          connected = parsed.data.connected;
          for (const notify of listeners) notify();
        });
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        subscription?.remove();
        subscription = undefined;
      };
    },
  };
}

export const hardwareKeyboard = createHardwareKeyboardSignal(HardwareKeyboardNative);

/** Whether a hardware keyboard is attached right now. */
export function useHardwareKeyboard(signal: HardwareKeyboardSignal = hardwareKeyboard): boolean {
  return useStore(signal, (connected) => connected);
}

/** Follows the number keys of an attached keyboard, 1 to 9 (iOS). They work without a focused field. */
export function onHardwareDigit(
  onDigit: (digit: number) => void,
  native: HardwareKeyboardModule | null = HardwareKeyboardNative,
): () => void {
  const subscription = native?.addListener("onDigit", (event) => {
    const parsed = digitEvent.safeParse(event);
    if (parsed.success) onDigit(parsed.data.digit);
  });
  return () => subscription?.remove();
}
