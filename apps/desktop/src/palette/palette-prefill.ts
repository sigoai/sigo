import { type Accessor, effect, type Signal, signal } from "nsh";
import { SigoShortcuts } from "sigo-native";

/** Words that the Command palette starts with when it opens next. */
const palettePrefill = signal<string | null>(null);

/**
 * Gives the words to the palette once it is open, with every computer in range. A closed palette
 * goes back to the range of the sidebar.
 */
export function usePrefill(
  isOpen: Accessor<boolean>,
  everywhere: Signal<boolean>,
  query: Signal<string>,
): void {
  effect(() => {
    if (!isOpen()) everywhere.set(false);
  });
  effect(() => {
    const asked = palettePrefill();
    if (asked === null || !isOpen()) return;
    palettePrefill.set(null);
    everywhere.set(true);
    query.set(asked);
  });
}

/** Opens the Command palette on every computer with `query` already typed. */
export function searchEverywhereFor(query: string, restorePaneId: string): void {
  palettePrefill.set(query);
  void SigoShortcuts.openPalette("all", restorePaneId).catch(() => {
    // Non-fatal when shortcuts service is unavailable in standalone fixtures.
    palettePrefill.set(null);
  });
}
