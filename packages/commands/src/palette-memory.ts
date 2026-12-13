// Palette memory (ADR-0065): per-item decaying visit scores and bounded "query chose item" records, kept on one device
// for one account. Pure and immutable: every update returns a new memory value.

import { z } from "zod";

import { normalizeQuery } from "./matching.ts";
import type { IsOwnerAuthorized, OwnerKey } from "./owner.ts";
import { compareIds, parseStoredJson } from "./stored-value.ts";

export const PALETTE_MEMORY_HALF_LIFE_MS: number = 3 * 24 * 60 * 60 * 1000;
export const PALETTE_MEMORY_CHOICE_LIMIT: number = 500;
export const PALETTE_MEMORY_VISIT_LIMIT: number = 1000;

/** Decaying visit score of one item; `score` is as of `visitedAt`. */
export interface PaletteVisit {
  readonly itemId: string;
  readonly owner: OwnerKey;
  readonly score: number;
  readonly visitedAt: number;
}

/** The item chosen for a normalized query in one Scope. */
export interface PaletteChoice {
  readonly scope: string;
  readonly query: string;
  readonly itemId: string;
  readonly owner: OwnerKey;
  readonly chosenAt: number;
}

/**
 * One account's Palette memory. `visits` and `choices` are ordered most recent first;
 * `choices` holds at most one entry per (Scope, normalized query) and is LRU-bounded.
 */
export interface PaletteMemory {
  readonly version: 1;
  readonly accountId: string;
  readonly visits: readonly PaletteVisit[];
  readonly choices: readonly PaletteChoice[];
}

const paletteMemorySchema: z.ZodType<PaletteMemory> = z.object({
  version: z.literal(1),
  accountId: z.string(),
  visits: z.array(
    z.object({
      itemId: z.string(),
      owner: z.string(),
      score: z.number().finite().nonnegative(),
      visitedAt: z.number().finite(),
    }),
  ),
  choices: z.array(
    z.object({
      scope: z.string(),
      query: z.string(),
      itemId: z.string(),
      owner: z.string(),
      chosenAt: z.number().finite(),
    }),
  ),
});

export interface MemoryItemRef {
  readonly itemId: string;
  readonly owner: OwnerKey;
}

export interface MemoryChoiceInput extends MemoryItemRef {
  readonly query: string;
  /** Stable Scope key such as `root` or `spaces`. */
  readonly scope: string;
}

export interface MemoryReadOptions {
  readonly isOwnerAuthorized: IsOwnerAuthorized;
}

export function emptyPaletteMemory(accountId: string): PaletteMemory {
  return { version: 1, accountId, visits: [], choices: [] };
}

/** Visit score decayed to `now` with a three-day half-life. */
export function decayedScore(visit: PaletteVisit, now: number): number {
  const elapsed = Math.max(0, now - visit.visitedAt);
  return visit.score * 0.5 ** (elapsed / PALETTE_MEMORY_HALF_LIFE_MS);
}

/** Records one committed visit: decays the previous score to `now` and adds one. */
export function recordVisit(memory: PaletteMemory, ref: MemoryItemRef, now: number): PaletteMemory {
  const previous = memory.visits.find((visit) => sameItem(visit, ref));
  const score = (previous ? decayedScore(previous, now) : 0) + 1;
  const rest = memory.visits.filter((visit) => !sameItem(visit, ref));
  const visits = [{ itemId: ref.itemId, owner: ref.owner, score, visitedAt: now }, ...rest];
  return { ...memory, visits: visits.slice(0, PALETTE_MEMORY_VISIT_LIMIT) };
}

/** Records which item the user chose for a query in a Scope. Empty queries are not recorded. */
export function recordChoice(
  memory: PaletteMemory,
  input: MemoryChoiceInput,
  now: number,
): PaletteMemory {
  const query = normalizeQuery(input.query);
  if (query === "") return memory;
  const rest = memory.choices.filter(
    (choice) => choice.scope !== input.scope || choice.query !== query,
  );
  const choice = {
    scope: input.scope,
    query,
    itemId: input.itemId,
    owner: input.owner,
    chosenAt: now,
  };
  return { ...memory, choices: [choice, ...rest].slice(0, PALETTE_MEMORY_CHOICE_LIMIT) };
}

/** Decayed visit score for an item, or 0 when unknown or its owner is not authorized. */
export function visitScore(
  memory: PaletteMemory,
  itemId: string,
  options: MemoryReadOptions & { readonly now: number },
): number {
  const visit = memory.visits.find(
    (candidate) => candidate.itemId === itemId && options.isOwnerAuthorized(candidate.owner),
  );
  return visit ? decayedScore(visit, options.now) : 0;
}

/** Decayed visit scores of every authorized item, for ranking many items at once. */
export function visitScores(
  memory: PaletteMemory,
  options: MemoryReadOptions & { readonly now: number },
): ReadonlyMap<string, number> {
  const scores = new Map<string, number>();
  for (const visit of memory.visits) {
    if (!options.isOwnerAuthorized(visit.owner)) continue;
    scores.set(visit.itemId, (scores.get(visit.itemId) ?? 0) + decayedScore(visit, options.now));
  }
  return scores;
}

/** The item previously chosen for this normalized query and Scope, if its owner is still authorized. */
export function chosenItemId(
  memory: PaletteMemory,
  options: MemoryReadOptions & { readonly query: string; readonly scope: string },
): string | null {
  const query = normalizeQuery(options.query);
  const choice = memory.choices.find(
    (candidate) => candidate.scope === options.scope && candidate.query === query,
  );
  return choice && options.isOwnerAuthorized(choice.owner) ? choice.itemId : null;
}

/** Recent candidates: authorized visits ordered by last visit time, most recent first. */
export function recentVisits(
  memory: PaletteMemory,
  options: MemoryReadOptions & { readonly limit?: number },
): readonly PaletteVisit[] {
  const authorized = memory.visits.filter((visit) => options.isOwnerAuthorized(visit.owner));
  const ordered = authorized.toSorted(
    (a, b) => b.visitedAt - a.visitedAt || compareIds(a.itemId, b.itemId),
  );
  return options.limit === undefined ? ordered : ordered.slice(0, options.limit);
}

/** Best-effort physical cleanup after revocation, membership removal, or reconciliation on start. */
export function forgetUnauthorized(
  memory: PaletteMemory,
  isOwnerAuthorized: IsOwnerAuthorized,
): PaletteMemory {
  return {
    ...memory,
    visits: memory.visits.filter((visit) => isOwnerAuthorized(visit.owner)),
    choices: memory.choices.filter((choice) => isOwnerAuthorized(choice.owner)),
  };
}

export function serializePaletteMemory(memory: PaletteMemory): string {
  return JSON.stringify(memory);
}

/** Parses stored memory for `accountId`; malformed data or another account's memory yields empty memory. */
export function parsePaletteMemory(raw: string | null, accountId: string): PaletteMemory {
  const parsed = paletteMemorySchema.safeParse(parseStoredJson(raw));
  if (!parsed.success || parsed.data.accountId !== accountId) return emptyPaletteMemory(accountId);
  return {
    ...parsed.data,
    visits: parsed.data.visits.slice(0, PALETTE_MEMORY_VISIT_LIMIT),
    choices: parsed.data.choices.slice(0, PALETTE_MEMORY_CHOICE_LIMIT),
  };
}

function sameItem(a: MemoryItemRef, b: MemoryItemRef): boolean {
  return a.itemId === b.itemId && a.owner === b.owner;
}
