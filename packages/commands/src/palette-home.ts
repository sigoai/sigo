// Empty Command palette (ADR-0065, decision 0130, DeskPalette `empty`): `Recent`, `Needs you`, then `Favorites`.
// Recent comes from Palette memory visits recorded where navigation happens; the current destination is left out, and
// the previous destination is preselected only when it can still be opened. Pure: no storage, no React.

import type { Favorites } from "./favorites.ts";
import { listFavorites } from "./favorites.ts";
import { itemRefKey } from "./item-ref.ts";
import { itemOwner, type IsOwnerAuthorized } from "./owner.ts";
import type { PaletteItem } from "./palette-item.ts";
import { recentVisits, type PaletteMemory } from "./palette-memory.ts";
import { itemKindLabel, type PaletteResult } from "./palette-results.ts";

/** Rows per group in the empty palette, so it stays a short list to pick from. */
export const PALETTE_HOME_GROUP_LIMIT = 8;

export type PaletteHomeGroupLabel = "Recent" | "Needs you" | "Favorites";

export interface PaletteHomeGroup {
  readonly label: PaletteHomeGroupLabel;
  readonly results: readonly PaletteResult[];
}

export interface PaletteHomeOptions {
  readonly memory?: PaletteMemory | undefined;
  /** Favorites persisted on this device; absent until they load. */
  readonly favorites?: Favorites | undefined;
  /** Serialized Item ref of the destination shown now; never listed in Recent and never preselected. */
  readonly current?: string | undefined;
  readonly isOwnerAuthorized: IsOwnerAuthorized;
}

export interface PaletteHome {
  /** Non-empty groups in display order; each item appears once, in its first group. */
  readonly groups: readonly PaletteHomeGroup[];
  /** Row selected on open: the previous destination when it can still be opened. */
  readonly preselected: string | undefined;
}

const EMPTY_MATCH = { tier: "prefix", score: 0, positions: [], field: "title" } as const;

function result(id: string, item: PaletteItem): PaletteResult {
  return { id, item, kind: itemKindLabel(item.ref.kind), match: EMPTY_MATCH, highlight: [] };
}

export function paletteHome(
  items: readonly PaletteItem[],
  options: PaletteHomeOptions,
): PaletteHome {
  const { isOwnerAuthorized } = options;
  const byId = new Map<string, PaletteItem>();
  for (const item of items) {
    if (isOwnerAuthorized(itemOwner(item.ref))) byId.set(itemRefKey(item.ref), item);
  }
  const shown = new Set<string>(options.current === undefined ? [] : [options.current]);
  function take(ids: Iterable<string>): PaletteResult[] {
    const results: PaletteResult[] = [];
    for (const id of ids) {
      if (results.length >= PALETTE_HOME_GROUP_LIMIT) break;
      const item = byId.get(id);
      if (!item || shown.has(id)) continue;
      shown.add(id);
      results.push(result(id, item));
    }
    return results;
  }
  const memory = options.memory;
  const recent = take(
    memory ? recentVisits(memory, { isOwnerAuthorized }).map(({ itemId }) => itemId) : [],
  );
  const needsYou = take(
    [...byId].flatMap(([id, item]) => (item.accessories?.agentState === "Needs you" ? [id] : [])),
  );
  const favorites = take(
    options.favorites
      ? listFavorites(options.favorites, { isOwnerAuthorized }).map(({ itemId }) => itemId)
      : [],
  );
  const groups: PaletteHomeGroup[] = [];
  if (recent.length > 0) groups.push({ label: "Recent", results: recent });
  if (needsYou.length > 0) groups.push({ label: "Needs you", results: needsYou });
  if (favorites.length > 0) groups.push({ label: "Favorites", results: favorites });
  const previous = recent[0];
  return {
    groups,
    preselected: previous && !previous.item.accessories?.unavailable ? previous.id : undefined,
  };
}
