import { SigoShortcuts } from "sigo-native";

/** Opens the Command palette. The keyboard goes back to `paneId` when it closes. */
export function openSearch(paneId: string): void {
  void SigoShortcuts.openPalette("all", paneId, "").catch(() => {
    // Non-fatal when shortcuts service is unavailable in standalone fixtures.
  });
}
