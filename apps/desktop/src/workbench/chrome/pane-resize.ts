import { type Accessor, computed, effect } from "nsh";
import type { LayoutCommand } from "sigo-native";
import { type LayoutShellSnapshot, SigoLayout } from "sigo-native";

/** Below this width the title row of Resize mode shows the two keys without their words. */
const WORDS_MIN_WIDTH = 260;

/** Cancel and Save in the title row, with or without their words. */
export type ResizeActionsFit = "words" | "keys";

export interface PaneResize {
  readonly active: Accessor<boolean>;
  readonly fit: Accessor<ResizeActionsFit>;
  readonly begin: () => void;
  readonly save: () => void;
  readonly cancel: () => void;
}

function dispatch(intent: LayoutCommand) {
  void SigoLayout.dispatch(intent).catch(() => {
    // Non-fatal in standalone fixtures without a connected core.
  });
}

/** Keyboard Resize mode as one pane sees it (Decision 0183). `sigo-native` owns the mode and its keys. */
export function usePaneResize(
  paneId: string,
  layout: Accessor<LayoutShellSnapshot>,
  focusTerminal: () => void,
): PaneResize {
  const active = computed(() => layout().paneResize?.paneId === paneId);
  const fit = computed<ResizeActionsFit>(() => {
    const rect = layout().stagePanes?.find((entry) => entry.paneId === paneId);
    // The name gives way, so the keys fit in the smallest pane.
    return !rect || rect.width >= WORDS_MIN_WIDTH ? "words" : "keys";
  });
  // The terminal keeps the keyboard for the whole mode, so it still has it afterwards.
  effect(() => {
    if (active()) focusTerminal();
  });

  // A click on a button took the keyboard from the terminal.
  function end(type: "finishPaneResize" | "cancelPaneResize") {
    dispatch({ type });
    focusTerminal();
  }

  return {
    active,
    fit,
    begin: () => dispatch({ type: "beginPaneResize", paneId }),
    save: () => end("finishPaneResize"),
    cancel: () => end("cancelPaneResize"),
  };
}
