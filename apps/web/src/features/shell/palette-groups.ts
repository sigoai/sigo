import {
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
  /** The place that shows now. */
  readonly current: string | undefined;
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
  const possible = items.filter(({ accessories }) => accessories?.unavailable === undefined);
  const { groups } = paletteHome(possible, {
    memory,
    current,
    isOwnerAuthorized: rank.isOwnerAuthorized,
  });
  const shown = new Set(groups.flatMap(({ results }) => results.map(({ id }) => id)));
  const rest = ranked.filter(
    ({ id, item }) => !shown.has(id) && item.accessories?.unavailable === undefined,
  );
  return [
    ...groups,
    ...(rest.length > 0
      ? [{ label: groups.length > 0 ? "Everything else" : undefined, results: rest }]
      : []),
  ];
}
