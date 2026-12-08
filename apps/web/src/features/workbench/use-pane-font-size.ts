import { useRef, useState } from "react";

import { TERMINAL_FONT_SIZE, useAppearance } from "../settings/appearance.ts";
import {
  readViewportPreference,
  removeViewportPreference,
  saveViewportPreference,
} from "../settings/viewport-preferences.ts";
import { useShortcut } from "./shortcuts.ts";

export interface PaneFontSize {
  size: number | undefined;
  defaultSize: number;
  canIncrease: boolean;
  canDecrease: boolean;
  change(size: number | undefined): void;
  increase: () => false | void;
  decrease: () => false | void;
}

/** Remounted by WorkspacePane when the pane identifier changes, preserving local overrides for the same pane. */
export function usePaneFontSize(fontKey: string, registered: boolean): PaneFontSize {
  const defaultSize = useAppearance().terminalFontSize;
  const [size, setSize] = useState(() => {
    const stored = readViewportPreference(fontKey, -1);
    return stored < 0
      ? undefined
      : Math.min(TERMINAL_FONT_SIZE.max, Math.max(TERMINAL_FONT_SIZE.min, Math.round(stored)));
  });
  const selected = useRef(size);
  const currentSize = size ?? defaultSize;
  const canIncrease = currentSize < TERMINAL_FONT_SIZE.max;
  const canDecrease = currentSize > TERMINAL_FONT_SIZE.min;

  function change(next: number | undefined) {
    selected.current = next;
    setSize(next);
    if (next === undefined) removeViewportPreference(fontKey);
    else saveViewportPreference(fontKey, next);
  }

  function step(delta: 1 | -1) {
    // Step from the latest accepted value across rapid repeats, even before React commits the next render.
    const next = (selected.current ?? defaultSize) + delta;
    if (next < TERMINAL_FONT_SIZE.min || next > TERMINAL_FONT_SIZE.max) return false;
    change(next);
  }

  function increase() {
    return step(1);
  }

  function decrease() {
    return step(-1);
  }

  function reset() {
    if (selected.current === undefined) return false;
    change(undefined);
  }

  const scope = { registered, target: fontKey };
  useShortcut("font-increase", increase, { ...scope, available: canIncrease });
  useShortcut("font-decrease", decrease, { ...scope, available: canDecrease });
  useShortcut("font-reset", reset, { ...scope, available: size !== undefined });
  return { size, defaultSize, canIncrease, canDecrease, change, increase, decrease };
}
