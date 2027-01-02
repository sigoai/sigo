// Results list of the Command palette (ADR-0065, decision 0130): one list ranked across kinds, built from
// Palette items projected by their owning contexts. Adapts Palette items to `rankItems` so the palette needs no
// knowledge of Spaces, terminals, Bots, Tasks, or Commands.

import { itemRefKey, type ItemKind } from "./item-ref.ts";
import { matchText, prepareQuery, type ItemMatch, type WordMatch } from "./matching.ts";
import { itemOwner, type IsOwnerAuthorized } from "./owner.ts";
import type { PaletteItem, PaletteItemLabel } from "./palette-item.ts";
import type { PaletteMemory } from "./palette-memory.ts";
import { rankItems, type RankableItem } from "./ranking.ts";

/** Ranking weight for items on the sidebar-filtered computer: small, so habits and match quality still lead. */
export const FILTERED_COMPUTER_BOOST = 0.3;

const ITEM_KIND_LABELS: Readonly<Record<ItemKind, string>> = {
  space: "Space",
  terminal: "Terminal",
  bot: "Bot",
  "bot-conversation": "Conversation",
  task: "Task",
  label: "Label",
  project: "Project",
  workspace: "Workspace",
  document: "Document",
  "task-view": "View",
  explainer: "Explainer",
  computer: "Computer",
  "settings-page": "Settings",
  command: "Command",
};

/** Kind label shown at the end of a Results row (`Space`, `Terminal`, `Bot`, `Task`, `Command`). */
export function itemKindLabel(kind: ItemKind): string {
  return ITEM_KIND_LABELS[kind];
}

export interface PaletteResultsOptions {
  readonly query: string;
  readonly now: number;
  readonly isOwnerAuthorized: IsOwnerAuthorized;
  /** Stable Scope key; defaults to the root. */
  readonly scope?: string | undefined;
  readonly memory?: PaletteMemory | undefined;
  /** Environment the sidebar is filtered to; its items get a small boost but other computers stay searchable. */
  readonly boostEnvironmentId?: string | undefined;
  /** Workspace open in the window; its Tasks get the same small boost but other items stay searchable. */
  readonly boostWorkspaceId?: string | undefined;
}

/** A label that an item was found by, with the UTF-16 indices of the matched characters of its name. */
export type MatchedLabel<L = PaletteItemLabel> = L & { readonly positions: readonly number[] };

/** The labels that a match needs, as the row shows them; empty when the title is enough. */
export function matchedLabels<L extends PaletteItemLabel>(
  { wordMatch }: { readonly wordMatch?: WordMatch<L> },
  match: ItemMatch,
): MatchedLabel<L>[] {
  return (match.labels ?? []).flatMap(({ index, positions }) => {
    const label = wordMatch?.labels[index];
    return label ? [{ ...label, positions }] : [];
  });
}

export interface PaletteResult {
  /** Serialized Item ref; use it as the row value and to retain selection. */
  readonly id: string;
  readonly item: PaletteItem;
  /** Kind label for the row's trailing text. */
  readonly kind: string;
  readonly match: ItemMatch;
  /** UTF-16 indices of matched title characters; empty when the item matched a search term only. */
  readonly highlight: readonly number[];
  readonly subtitleMatch?: { readonly text: string; readonly positions: readonly number[] };
  /** Set when the title alone does not explain the match. */
  readonly matchedLabels?: readonly MatchedLabel[];
  /** The destination shown now (the current Space in the Spaces Scope); its row says `Current`. */
  readonly current?: true;
}

interface RankablePaletteItem extends RankableItem {
  readonly item: PaletteItem;
}

function workspaceOf(item: PaletteItem): string | undefined {
  return "workspaceId" in item.ref ? item.ref.workspaceId : undefined;
}

function environmentOf(item: PaletteItem): string | undefined {
  return "environmentId" in item.ref ? item.ref.environmentId : undefined;
}

/** Filters Palette items to authorized matches and orders them in one list. Pure. */
/** Rows kept per item kind, best ranked first, so the Results list stays small enough to render without virtualization. */
export const PALETTE_ROWS_PER_KIND = 50;

export function rankPaletteItems(
  items: readonly PaletteItem[],
  options: PaletteResultsOptions,
): PaletteResult[] {
  const rankable = items.map((item): RankablePaletteItem => ({
    id: itemRefKey(item.ref),
    title: item.title,
    searchTerms: item.subtitleTerms?.length
      ? [...item.subtitleTerms, ...item.searchTerms]
      : item.searchTerms,
    wordMatch: item.wordMatch,
    ...(item.fallbackMatch && { fallbackMatch: item.fallbackMatch }),
    owner: itemOwner(item.ref),
    status: item.accessories?.agentState,
    item,
  }));
  const boostedEnvironment = options.boostEnvironmentId;
  const boostedWorkspace = options.boostWorkspaceId;
  const ranked = rankItems(rankable, {
    query: options.query,
    scope: options.scope ?? "root",
    now: options.now,
    isOwnerAuthorized: options.isOwnerAuthorized,
    memory: options.memory,
    ...((boostedEnvironment !== undefined || boostedWorkspace !== undefined) && {
      contextBoost: (entry: RankablePaletteItem) =>
        (boostedEnvironment !== undefined && environmentOf(entry.item) === boostedEnvironment) ||
        (boostedWorkspace !== undefined && workspaceOf(entry.item) === boostedWorkspace)
          ? FILTERED_COMPUTER_BOOST
          : 0,
    }),
  });
  const query = prepareQuery(options.query);
  const perKind = new Map<PaletteItem["ref"]["kind"], number>();
  const results: PaletteResult[] = [];
  for (const { item, match } of ranked) {
    const source = item.item;
    const kind = source.ref.kind;
    const count = perKind.get(kind) ?? 0;
    if (count >= PALETTE_ROWS_PER_KIND) continue;
    perKind.set(kind, count + 1);
    const subtitleTerm =
      match.field === "title"
        ? match.tier === "exact"
          ? source.subtitleTerms?.find((term) => matchText(query, term)?.tier === "exact")
          : undefined
        : source.subtitleTerms?.[match.field.term];
    results.push({
      id: item.id,
      item: source,
      kind: itemKindLabel(kind),
      match,
      highlight: match.field === "title" ? match.positions : [],
      ...(subtitleTerm && { subtitleMatch: { text: subtitleTerm, positions: match.positions } }),
      ...(match.labels && { matchedLabels: matchedLabels(source, match) }),
    });
  }
  return results;
}
