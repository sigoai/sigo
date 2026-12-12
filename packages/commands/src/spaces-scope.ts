// Spaces Scope order (ADR-0065, decision 0130, DeskPalette `spaces`): on every platform, Spaces are listed most
// recently used first so the previous Space is on top, and the current Space is last and labelled `Current`. A typed
// query keeps match ranking; only the current Space moves to the end. Pure: no storage, no React.

import type { IsOwnerAuthorized } from "./owner.ts";
import { recentVisits, type PaletteMemory } from "./palette-memory.ts";
import type { PaletteResult } from "./palette-results.ts";

export interface SpacesScopeOptions {
  readonly query: string;
  readonly memory?: PaletteMemory | undefined;
  /** Serialized Item ref of the destination shown now. */
  readonly current?: string | undefined;
  readonly isOwnerAuthorized: IsOwnerAuthorized;
}

/** Reorders ranked Spaces Scope results: recent first on an empty query, the current Space last. */
export function orderSpacesScope(
  ranked: readonly PaletteResult[],
  options: SpacesScopeOptions,
): PaletteResult[] {
  let rows = [...ranked];
  if (options.query.trim() === "" && options.memory) {
    const order = new Map(
      recentVisits(options.memory, { isOwnerAuthorized: options.isOwnerAuthorized }).map(
        ({ itemId }, index) => [itemId, index],
      ),
    );
    const rank = (id: string) => order.get(id) ?? order.size;
    // Stable sort: Spaces never visited keep their ranked order after the recent ones.
    rows = rows.toSorted((a, b) => rank(a.id) - rank(b.id));
  }
  const current = rows.find(({ id }) => id === options.current);
  if (!current) return rows;
  return [...rows.filter((row) => row !== current), { ...current, current: true }];
}

/** Row selected when the Spaces Scope opens: the first one that can still be opened (the previous Space). */
export function spacesScopePreselected(results: readonly PaletteResult[]): string | undefined {
  return results.find(({ item }) => !item.accessories?.unavailable)?.id;
}
