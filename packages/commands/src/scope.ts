// Scopes of the Command palette (ADR-0065, decision 0130). A Scope narrows the palette to a kind of Palette item or to
// a container item such as a Space; the palette's back stack is a stack of Scopes, root first. Pure and immutable.

import { itemRefKey, type ItemKind } from "./item-ref.ts";
import type { PaletteItem, Scope } from "./palette-item.ts";

/** Back stack of Scopes, outermost first; empty at the root. */
export type ScopeStack = readonly Scope[];

/** Scope key for ranking and Palette memory at the root. */
export const ROOT_SCOPE_KEY = "root";

interface KindScope {
  readonly itemKind: ItemKind;
  /** Chip label and the name typed before `Tab`. */
  readonly name: string;
  /** Other names that lock the same Scope (lowercase). */
  readonly aliases: readonly string[];
  /** Input accelerator typed at the start of a root query. */
  readonly prefix?: string;
}

/** Kinds a Scope can be locked to by name or prefix, in the order they are offered. */
const KIND_SCOPES: readonly KindScope[] = [
  { itemKind: "space", name: "Spaces", aliases: ["space"] },
  { itemKind: "terminal", name: "Terminals", aliases: ["terminal"] },
  { itemKind: "bot", name: "Bots", aliases: ["bot"], prefix: "@" },
  { itemKind: "task", name: "Tasks", aliases: ["task"], prefix: "#" },
  { itemKind: "command", name: "Commands", aliases: ["command"], prefix: ">" },
];

/** Scope listing one kind of Palette item. */
export function itemScope(itemKind: ItemKind): Scope {
  return { kind: "items", itemKind };
}

/** Innermost Scope, or `undefined` at the root. */
export function currentScope(stack: ScopeStack): Scope | undefined {
  return stack.at(-1);
}

/** Goes one level deeper; pushing the Scope that is already current keeps the stack. */
export function pushScope(stack: ScopeStack, scope: Scope): ScopeStack {
  const current = currentScope(stack);
  if (current && scopeKey(current) === scopeKey(scope)) return stack;
  return [...stack, scope];
}

/** Goes back one level; the root stays the root. */
export function popScope(stack: ScopeStack): ScopeStack {
  return stack.length === 0 ? stack : stack.slice(0, -1);
}

/** Stable key of a Scope (ids only) for ranking and Palette memory; `root` when there is none. */
export function scopeKey(scope: Scope | undefined): string {
  if (!scope) return ROOT_SCOPE_KEY;
  return scope.kind === "items"
    ? `items:${scope.itemKind}`
    : `inside:${itemRefKey(scope.container)}`;
}

function kindScope(itemKind: ItemKind): KindScope | undefined {
  return KIND_SCOPES.find((entry) => entry.itemKind === itemKind);
}

/** Kind Scope whose name the query is (singular or plural, any case), for `Tab` to lock. */
export function scopeByName(query: string): Scope | undefined {
  const typed = query.trim().toLowerCase();
  if (!typed) return undefined;
  const entry = KIND_SCOPES.find(
    ({ name, aliases }) => name.toLowerCase() === typed || aliases.includes(typed),
  );
  return entry && itemScope(entry.itemKind);
}

/** `>`, `@`, or `#` at the start of a root query: the Scope it stands for and the rest of the query. */
export function splitScopePrefix(query: string): { scope: Scope; query: string } | undefined {
  const entry = KIND_SCOPES.find(({ prefix }) => prefix !== undefined && query.startsWith(prefix));
  return entry && { scope: itemScope(entry.itemKind), query: query.slice(1) };
}

/** Chip label: the kind's plural name, or the container's title for an inside Scope. */
export function scopeLabel(scope: Scope, containerTitle = ""): string {
  if (scope.kind === "inside") return containerTitle;
  return kindScope(scope.itemKind)?.name ?? scope.itemKind;
}

/** Search field placeholder while the Scope is current (`Search Spaces`, `Search in sigo`). */
export function scopePlaceholder(scope: Scope, containerTitle = ""): string {
  return scope.kind === "inside" ? `Search in ${containerTitle}` : `Search ${scopeLabel(scope)}`;
}

/**
 * Palette items the Scope lists. A kind Scope keeps that kind; the root and inside Scopes keep the given items,
 * because a container's items come from its owning context rather than from the root list.
 */
export function itemsInScope(
  items: readonly PaletteItem[],
  scope: Scope | undefined,
): readonly PaletteItem[] {
  if (scope?.kind !== "items") return items;
  return items.filter(({ ref }) => ref.kind === scope.itemKind);
}
