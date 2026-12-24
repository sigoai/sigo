import {
  itemRefKey,
  itemsInScope,
  paletteHome,
  rankPaletteItems,
  scopeKey,
  scopeLabel,
  type IsOwnerAuthorized,
  type PaletteItem,
  type PaletteMemory,
  type PaletteResult,
  type Scope,
} from "@sigo/commands";

export interface PaletteGroup {
  readonly label: string | undefined;
  readonly results: readonly PaletteResult[];
}

/**
 * What the palette lists. Without a query: Recent, Needs you, then everything else that can be done
 * now. With one: a single list, where what the person uses comes first among equal matches.
 */
export function paletteGroups({
  items,
  query,
  scope,
  memory,
  current,
  ...rank
}: {
  readonly items: readonly PaletteItem[];
  readonly query: string;
  readonly scope: Scope | undefined;
  readonly now: number;
  readonly memory: PaletteMemory;
  /** Item keys of what shows now. */
  readonly current: readonly string[];
  readonly isOwnerAuthorized: IsOwnerAuthorized;
  readonly boostWorkspaceId?: string;
}): PaletteGroup[] {
  const ranked = rankPaletteItems(scope ? itemsInScope(items, scope) : items, {
    ...rank,
    query,
    memory,
    ...(scope && { scope: scopeKey(scope) }),
  });
  if (scope || query.trim())
    return ranked.length > 0
      ? [{ label: scope ? scopeLabel(scope) : "Results", results: ranked }]
      : [];
  // Neither what shows already nor what cannot be done now.
  const possible = items.filter(
    ({ ref, accessories }) =>
      accessories?.unavailable === undefined && !current.includes(itemRefKey(ref)),
  );
  const { groups } = paletteHome(possible, {
    memory,
    isOwnerAuthorized: rank.isOwnerAuthorized,
  });
  const shown = new Set(groups.flatMap(({ results }) => results.map(({ id }) => id)));
  const offered = new Set(possible.map(({ ref }) => itemRefKey(ref)));
  const rest = ranked.filter(({ id }) => offered.has(id) && !shown.has(id));
  return [
    ...groups,
    ...(rest.length > 0
      ? [{ label: groups.length > 0 ? "Everything else" : undefined, results: rest }]
      : []),
  ];
}
