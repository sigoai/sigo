import { itemRefKey } from "./item-ref.ts";
import type { PaletteItem } from "./palette-item.ts";

// Local and remote Palette sources (ADR-0065, SIGO-742). Local items come from caches synchronously; remote items
// (account-wide Task search) arrive later. Both join one list ranked by the same matcher, so a late exact match still
// lands above a local fuzzy one, and the selection holds on to the row the user picked by its full item reference.

/** Local items, then remote items not already listed; an item found by both appears once, as the local item. */
export function mergePaletteItems(
  local: readonly PaletteItem[],
  remote: readonly PaletteItem[],
): PaletteItem[] {
  if (remote.length === 0) return [...local];
  const seen = new Set(local.map(({ ref }) => itemRefKey(ref)));
  const merged = [...local];
  for (const item of remote) {
    const id = itemRefKey(item.ref);
    if (seen.has(id)) continue;
    seen.add(id);
    merged.push(item);
  }
  return merged;
}

export interface PaletteSelectionInput {
  /** Result id the user moved to (pointer or arrow keys) for the current query and Scope. */
  readonly picked?: string | undefined;
  /** Default row while the user has not picked one, usually the first result. */
  readonly fallback?: string | undefined;
}

/**
 * Selected Result id. Until the user picks a row the default follows the results (so the first remote batch can take
 * it); after a pick the row stays selected wherever it moves, and if it leaves the results nothing is selected, so
 * Enter cannot run a different row.
 */
export function paletteSelection(
  resultIds: readonly string[],
  { picked, fallback }: PaletteSelectionInput,
): string | undefined {
  if (picked) return resultIds.includes(picked) ? picked : undefined;
  return fallback;
}
