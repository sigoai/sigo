// Palette ranking (ADR-0065): match tier first; within a tier, the item chosen for the same query and Scope, then
// decayed visit score plus status and caller context boosts, then match score, then stable item id.

import {
  type ItemMatch,
  matchItem,
  prepareQuery,
  type TextMatchTier,
  type WordMatch,
} from "./matching.ts";
import type { IsOwnerAuthorized, OwnerKey } from "./owner.ts";
import { chosenItemId, type PaletteMemory, visitScores } from "./palette-memory.ts";
import { compareIds } from "./stored-value.ts";

/** Boost for `Needs you` and `Error` items: below one fresh visit so habits still lead. */
export const PALETTE_STATUS_BOOST = 0.3;

/** Canonical agent states that can be attached to a Palette item. */
export type PaletteItemStatus = "Needs you" | "In progress" | "Done" | "Idle" | "Error";

/** Minimal shape ranking needs; Palette items from the registry can be adapted to it. */
export interface RankableItem {
  /** Stable id built from the item's typed reference (ids only, never names). */
  readonly id: string;
  readonly title: string;
  readonly searchTerms?: readonly string[] | undefined;
  readonly wordMatch?: WordMatch | undefined;
  readonly fallbackMatch?: { readonly tier: TextMatchTier; readonly score: number } | undefined;
  readonly owner: OwnerKey;
  readonly status?: PaletteItemStatus | undefined;
}

export interface RankOptions<T extends RankableItem> {
  readonly query: string;
  /** Stable Scope key such as `root` or `spaces`; choices are remembered per Scope. */
  readonly scope: string;
  readonly now: number;
  readonly isOwnerAuthorized: IsOwnerAuthorized;
  readonly memory?: PaletteMemory | undefined;
  /** Caller context weight, e.g. the sidebar computer filter or the current Workspace. Keep it small. */
  readonly contextBoost?: ((item: T) => number) | undefined;
}

export interface RankedItem<T extends RankableItem> {
  readonly item: T;
  readonly match: ItemMatch;
  /** True when this item was chosen before for the same query and Scope. */
  readonly chosen: boolean;
  /** Decayed visit score plus status and context boosts. */
  readonly weight: number;
}

/** Filters to authorized, matching items and orders them. Pure: same inputs give the same order. */
export function rankItems<T extends RankableItem>(
  items: readonly T[],
  options: RankOptions<T>,
): RankedItem<T>[] {
  const { isOwnerAuthorized, memory, now } = options;
  const prepared = prepareQuery(options.query);
  const query = prepared.normalized;
  const scores = memory
    ? visitScores(memory, { isOwnerAuthorized, now })
    : new Map<string, number>();
  const chosenId =
    memory && query !== ""
      ? chosenItemId(memory, { isOwnerAuthorized, query, scope: options.scope })
      : null;

  const exact: RankedItem<T>[] = [];
  const prefix: RankedItem<T>[] = [];
  const wordInitial: RankedItem<T>[] = [];
  const fuzzy: RankedItem<T>[] = [];
  const label: RankedItem<T>[] = [];
  for (const item of items) {
    if (!isOwnerAuthorized(item.owner)) continue;
    const match =
      matchItem(prepared, item) ??
      (query !== "" && item.fallbackMatch
        ? {
            tier: item.fallbackMatch.tier,
            score: item.fallbackMatch.score,
            positions: [],
            field: { term: -1 } as const,
          }
        : null);
    if (!match) continue;
    const weight =
      (scores.get(item.id) ?? 0) + statusBoost(item.status) + (options.contextBoost?.(item) ?? 0);
    const entry: RankedItem<T> = { item, match, chosen: item.id === chosenId, weight };
    if (match.tier === "exact") exact.push(entry);
    else if (match.tier === "prefix") prefix.push(entry);
    else if (match.tier === "word-initial") wordInitial.push(entry);
    else if (match.tier === "fuzzy") fuzzy.push(entry);
    else label.push(entry);
  }
  if (exact.length > 1) exact.sort(compareWithinTier);
  if (prefix.length > 1) prefix.sort(compareWithinTier);
  if (wordInitial.length > 1) wordInitial.sort(compareWithinTier);
  if (fuzzy.length > 1) fuzzy.sort(compareWithinTier);
  if (label.length > 1) label.sort(compareWithinTier);
  return [...exact, ...prefix, ...wordInitial, ...fuzzy, ...label];
}

function statusBoost(status: PaletteItemStatus | undefined): number {
  return status === "Needs you" || status === "Error" ? PALETTE_STATUS_BOOST : 0;
}

function compareWithinTier<T extends RankableItem>(a: RankedItem<T>, b: RankedItem<T>): number {
  if (a.chosen !== b.chosen) return a.chosen ? -1 : 1;
  if (a.weight !== b.weight) return b.weight - a.weight;
  if (a.match.score !== b.match.score) return b.match.score - a.match.score;
  return compareIds(a.item.id, b.item.id);
}
