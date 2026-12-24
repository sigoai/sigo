import { type Accessor, cleanup, effect, keymap } from "nsh";

/**
 * Gives a search field the arrow keys and Escape for the list under it while the field has the
 * keyboard. The native field editor reports none of them to `onKeyDown` or `onKeyPress`, and AppKit
 * takes the keyboard away from the field on an Escape that nothing consumes.
 */
export function useListSearchKeys(
  focused: Accessor<boolean>,
  keys: { readonly onMove: (delta: number) => void; readonly onEscape: () => void },
): void {
  effect(() => {
    if (!focused()) return;
    const step = { when: "always", repeat: true, forFocus: true } as const;
    const unbind = [
      keymap.bind("down", () => keys.onMove(1), step),
      keymap.bind("up", () => keys.onMove(-1), step),
      keymap.bind("escape", keys.onEscape, { when: "always", forFocus: true }),
    ];
    cleanup(() => {
      for (const release of unbind) release();
    });
  });
}
