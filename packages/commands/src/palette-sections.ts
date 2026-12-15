// Grouped rows inside a container Scope (ADR-0065, decision 0130, DeskPalette `inside`): going inside a Space lists
// its terminals grouped by tab. The owning context supplies the sections (labels and items); this module only filters,
// ranks within each section, and keeps each item once. Pure: no storage, no React.

import { itemRefKey } from "./item-ref.ts";
import { compareMatchTiers } from "./matching.ts";
import { itemOwner } from "./owner.ts";
import type { PaletteItem } from "./palette-item.ts";
import {
  itemKindLabel,
  rankPaletteItems,
  type PaletteResult,
  type PaletteResultsOptions,
} from "./palette-results.ts";

/** One group of a container's items, such as a tab of a Space (`Tab 1 · main`). */
export interface PaletteSection {
  readonly label: string;
  readonly items: readonly PaletteItem[];
  /** Effective shortcut labels shown on the section's first row (`⌘1` for the first tab). */
  readonly shortcut?: readonly string[] | undefined;
}

export interface PaletteSectionGroup {
  readonly label: string;
  readonly results: readonly PaletteResult[];
  readonly shortcut?: readonly string[] | undefined;
}

const EMPTY_MATCH = { tier: "prefix", score: 0, positions: [], field: "title" } as const;

/**
 * Sections in their own order. An empty query keeps each section's item order; a query keeps matching items ranked
 * within their section. An item listed in two sections stays in the first unless a subtitle term
 * in another section matches better or ties the exact title. Sections left empty are dropped.
 */
export function paletteSections(
  sections: readonly PaletteSection[],
  options: PaletteResultsOptions,
): PaletteSectionGroup[] {
  const shown = new Set<string>();
  const groups: PaletteSectionGroup[] = [];
  const placement = new Map<string, PaletteResult>();
  const query = options.query.trim();
  for (const { label, items, shortcut } of sections) {
    const fresh = items.filter((item) => {
      const id = itemRefKey(item.ref);
      if (!options.isOwnerAuthorized(itemOwner(item.ref))) return false;
      if (shown.has(id) && (!query || !item.subtitleTerms?.length)) return false;
      shown.add(id);
      return true;
    });
    const results = query
      ? rankPaletteItems(fresh, options)
      : fresh.map((item): PaletteResult => ({
          id: itemRefKey(item.ref),
          item,
          kind: itemKindLabel(item.ref.kind),
          match: EMPTY_MATCH,
          highlight: [],
        }));
    for (const result of results) {
      const previous = placement.get(result.id);
      if (!previous || (result.subtitleMatch && betterMatch(result, previous)))
        placement.set(result.id, result);
    }
    groups.push({ label, results, ...(shortcut && { shortcut }) });
  }
  return groups.flatMap(({ label, results, shortcut }) => {
    const visible = results.filter((result) => placement.get(result.id) === result);
    return visible.length ? [{ label, results: visible, ...(shortcut && { shortcut }) }] : [];
  });
}

function betterMatch(candidate: PaletteResult, previous: PaletteResult): boolean {
  const tier = compareMatchTiers(candidate.match.tier, previous.match.tier);
  if (tier !== 0) return tier < 0;
  if (candidate.match.score !== previous.match.score)
    return candidate.match.score > previous.match.score;
  return candidate.match.tier === "exact" && !previous.subtitleMatch;
}
