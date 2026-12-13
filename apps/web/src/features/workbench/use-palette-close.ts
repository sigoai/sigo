import { useRef } from "react";

import { useWorkbenchOverlays } from "./workbench-overlays.tsx";

// Closing the Command palette with a follow-up (ADR-0065): a Command that moves focus elsewhere (a new tab, Scratch,
// a dialog) runs once the palette's focus trap is gone; plain closing returns focus to where the palette opened.

export function usePaletteClose(generation: number, onOpenChange: () => void) {
  const { forgetFocus, ownsFocus, restoreFocus } = useWorkbenchOverlays();
  const followUp = useRef<{ generation: number; run?: () => boolean } | undefined>(undefined);
  return {
    /** Closes the palette, keeping focus for a follow-up; `run` moves focus and returns whether it did. */
    closeFor: (run?: () => boolean) => {
      followUp.current = run ? { generation, run } : { generation };
      onOpenChange();
    },
    /** Closes the palette before running a palette-only Command that opens its own surface. */
    closeThen: (run: () => void) => {
      return () => {
        followUp.current = { generation };
        onOpenChange();
        run();
      };
    },
    /** Navigation moves focus to the destination, so the palette gives up its saved focus. */
    closeForNavigation: () => {
      forgetFocus(generation);
      onOpenChange();
    },
    /** The dialog's `onCloseAutoFocus`: runs the follow-up, or restores focus. */
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault();
      if (followUp.current?.generation !== generation) {
        restoreFocus(generation);
        return;
      }
      const { run } = followUp.current;
      followUp.current = undefined;
      if (!ownsFocus(generation) || !run) return;
      if (run()) forgetFocus(generation);
      else restoreFocus(generation);
    },
  };
}
