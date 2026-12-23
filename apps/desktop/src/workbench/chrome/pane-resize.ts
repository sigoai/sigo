import { type Accessor, computed, effect } from "nsh";
import { type LayoutShellSnapshot, SigoLayout } from "sigo-native";

/** Below this width the title row of Resize mode shows the two keys without their words. */
const WORDS_MIN_WIDTH = 260;

export interface PaneResize {
  readonly active: Accessor<boolean>;
  readonly tight: Accessor<boolean>;
  readonly begin: () => void;
  readonly save: () => void;
  readonly cancel: () => void;
}

function dispatch(intent: Record<string, unknown>) {
  void SigoLayout.dispatch(JSON.stringify(intent)).catch(() => {
    // Non-fatal in standalone fixtures without a connected core.
  });
}

/** Keyboard Resize mode as one pane sees it (Decision 0180). `sigo-native` owns the mode and its keys. */
export function usePaneResize(
  paneId: string,
  layout: Accessor<LayoutShellSnapshot>,
  focusTerminal: () => void,
): PaneResize {
  const active = computed(() => layout().paneResize?.paneId === paneId);
  const tight = computed(() => {
    const rect = layout().stagePanes?.find((entry) => entry.paneId === paneId);
    return rect !== undefined && rect.width < WORDS_MIN_WIDTH;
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
    tight,
    begin: () => dispatch({ type: "beginPaneResize", paneId }),
    save: () => end("finishPaneResize"),
    cancel: () => end("cancelPaneResize"),
  };
}
