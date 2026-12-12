import type { Favorites } from "@sigo/commands";

import type { PaletteAccount } from "./palette-memory-storage.ts";

// Favorites read by the empty Command palette (ADR-0065). Transitional: no Favorites until SIGO-741 persists them,
// so the `Favorites` group stays empty (removed by SIGO-741, which reads its Favorites store here).

export function usePaletteFavorites(_account: PaletteAccount | undefined): Favorites | undefined {
  return undefined;
}
