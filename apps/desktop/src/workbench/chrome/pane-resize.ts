import { type Accessor, computed, effect } from "nsh";
import { type LayoutShellSnapshot, SigoLayout } from "sigo-native";

/** Left padding of a title row without window controls (`PaneTitleRow`). */
export const TITLE_ROW_INSET = 16;
/** Below this room the title row of Resize mode shows the two keys without their words. */
const WORDS_MIN_ROOM = 244;
/** Below this room the two keys do not fit beside the window controls. */
const KEYS_MIN_ROOM = 80;

/**
 * Where Cancel and Save go: in the title row with or without their words, or, in a first card
 * that the window controls fill, as keys under it.
 */
export type ResizeActionsFit = "words" | "keys" | "below";

export interface PaneResize {
  readonly active: Accessor<boolean>;
  readonly fit: Accessor<ResizeActionsFit>;
  readonly begin: () => void;
  readonly save: () => void;
  readonly cancel: () => void;
}

function dispatch(intent: Record<string, unknown>) {
  void SigoLayout.dispatch(JSON.stringify(intent)).catch(() => {
    // Non-fatal in standalone fixtures without a connected core.
  });
}

/** Keyboard Resize mode as one pane sees it (Decision 0183). `sigo-native` owns the mode and its keys. */
export function usePaneResize(
  paneId: string,
  layout: Accessor<LayoutShellSnapshot>,
  leadInset: Accessor<number>,
  focusTerminal: () => void,
): PaneResize {
  const active = computed(() => layout().paneResize?.paneId === paneId);
  const fit = computed<ResizeActionsFit>(() => {
    const rect = layout().stagePanes?.find((entry) => entry.paneId === paneId);
    if (!rect) return "words";
    const room = rect.width - (leadInset() || TITLE_ROW_INSET);
    if (room >= WORDS_MIN_ROOM) return "words";
    // Without window controls the name gives way, so the keys fit in the smallest pane.
    return room >= KEYS_MIN_ROOM || leadInset() === 0 ? "keys" : "below";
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
