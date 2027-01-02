import { type Accessor, effect, type Signal, untracked } from "nsh";
import { SigoShortcuts } from "sigo-native";

/**
 * Starts the palette with the words it was opened with, and then with every computer in range. A
 * closed palette goes back to the range of the sidebar.
 */
export function usePrefill(
  isOpen: Accessor<boolean>,
  openedWith: Accessor<string>,
  everywhere: Signal<boolean>,
  query: Signal<string>,
): void {
  effect(() => {
    // Later changes of these words come from the field itself.
    const words = isOpen() ? untracked(openedWith) : "";
    everywhere.set(words.length > 0);
    if (words) query.set(words);
  });
}

/** Opens the Command palette on every computer with `query` already typed. */
export function searchEverywhereFor(query: string, restorePaneId: string): void {
  void SigoShortcuts.openPalette("all", restorePaneId, query).catch(() => {
    // Non-fatal when shortcuts service is unavailable in standalone fixtures.
  });
}
