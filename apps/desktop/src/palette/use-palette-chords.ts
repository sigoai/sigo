import { type Accessor, cleanup, effect, keymap } from "nsh";

/**
 * The search fields keep Command chords from the dialog's `onKeyDown`, and the app's own Cmd+K
 * would only open this palette again. The newest binding of a keystroke runs.
 */
export function usePaletteChords(
  isOpen: Accessor<boolean>,
  handlers: { readonly onActions: () => void; readonly onAlternate: () => void },
): void {
  effect(() => {
    if (!isOpen()) return;
    const inPalette = { when: "always", overFocused: true } as const;
    const unbindActions = keymap.bind("cmd+k", handlers.onActions, inPalette);
    const unbindAlternate = keymap.bind("cmd+enter", handlers.onAlternate, inPalette);
    cleanup(() => {
      unbindActions();
      unbindAlternate();
    });
  });
}
