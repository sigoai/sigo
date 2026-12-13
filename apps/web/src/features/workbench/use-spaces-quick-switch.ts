import {
  QUICK_SWITCH_IDLE,
  stepQuickSwitch,
  type QuickSwitchEvent,
  type QuickSwitchPhase,
} from "@sigo/commands";
import { useEffect, useEffectEvent, useState } from "react";

import { useShortcut } from "./shortcuts.ts";

// Spaces Scope entry and quick switch (ADR-0065, decision 0130, DeskPalette `spaces` / `spaces-switching`). The
// `search-spaces` shortcut (Cmd+P on macOS Desktop; no default on Web or Windows/Linux) drives the pure
// `stepQuickSwitch` machine; this hook only maps DOM events onto it. The shortcut dispatcher already drops key repeat
// and IME composition, and the native menu only shows the chord text, so presses always arrive from the page.

export interface SpacesQuickSwitchActions {
  /** Opens the palette in the Spaces Scope, or enters that Scope in the open palette. */
  openSpaces: () => void | false;
  /** Selects the next Space in recent order. */
  advance: () => void;
  /** Whether the selected row can still be opened when Cmd is released. */
  selectionAvailable: () => boolean;
  /** Opens the selected Space. */
  commit: () => void;
  /** Closes the palette without opening anything. */
  dismiss: () => void;
}

export function useSpacesQuickSwitch(
  {
    open,
    inSpaces,
    quickSwitch,
  }: {
    open: boolean;
    inSpaces: boolean;
    /**
     * Quick switch runs only on macOS Desktop, with Cmd held (ADR-0065). Elsewhere the `search-spaces` key only opens
     * the Spaces Scope.
     */
    quickSwitch: boolean;
  },
  actions: SpacesQuickSwitchActions,
) {
  const [phase, setPhase] = useState<QuickSwitchPhase>(QUICK_SWITCH_IDLE);
  // Closing the palette or leaving the Spaces Scope ends any press in progress.
  const [watched, setWatched] = useState({ open, inSpaces });
  if (watched.open !== open || watched.inSpaces !== inSpaces) {
    setWatched({ open, inSpaces });
    if ((watched.open && !open) || (watched.inSpaces && !inSpaces)) setPhase(QUICK_SWITCH_IDLE);
  }

  function dispatch(event: QuickSwitchEvent): boolean {
    const step = stepQuickSwitch(phase, event);
    setPhase(step.phase);
    if (!step.effect) return false;
    switch (step.effect) {
      case "open-spaces":
        return actions.openSpaces() !== false;
      case "advance":
        actions.advance();
        return true;
      case "commit":
        actions.commit();
        return true;
      case "dismiss":
        actions.dismiss();
        return true;
    }
  }

  // An unhandled press (the palette could not open) returns false so the key keeps its default.
  useShortcut("search-spaces", () => {
    const handled = quickSwitch
      ? dispatch({ kind: "press", repeat: false, composing: false })
      : actions.openSpaces() !== false;
    return handled ? undefined : false;
  });

  const onRelease = useEffectEvent((event: KeyboardEvent) => {
    if (event.key === "Meta")
      dispatch({ kind: "release", selectionAvailable: actions.selectionAvailable() });
  });
  const onBlur = useEffectEvent(() => dispatch({ kind: "blur" }));
  const onComposition = useEffectEvent(() => dispatch({ kind: "composition" }));
  const holding = phase === "held" || phase === "switching";
  useEffect(() => {
    if (!holding) return;
    // Only while Cmd may still be held after an entry press: its release, focus loss, and IME composition.
    window.addEventListener("keyup", onRelease, true);
    window.addEventListener("blur", onBlur);
    document.addEventListener("compositionstart", onComposition, true);
    return () => {
      window.removeEventListener("keyup", onRelease, true);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("compositionstart", onComposition, true);
    };
  }, [holding]);

  return {
    /** Quick switch is armed (DeskPalette `spaces-switching`): releasing Cmd opens the selection. */
    switching: phase === "switching",
    /** Esc: cancels an armed quick switch (closing the palette) and returns true; otherwise the key grammar runs. */
    escape: () => dispatch({ kind: "escape" }),
  };
}
