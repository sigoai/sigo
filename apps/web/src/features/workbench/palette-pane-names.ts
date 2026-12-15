import { paneName, terminalPaneNodes, type LayoutNode } from "@sigo/layout/contract";

/** When a result matched a Pane name, look for that name in the latest layout before opening. */
export interface NamedPanePreference {
  readonly name: string;
  /** Scopes the match when searching inside a Space. */
  readonly spaceId?: string | undefined;
}

/** Collect the names of the Panes in the given trees, grouped by terminal address. */
export function terminalPaneNames(roots: readonly LayoutNode[]): ReadonlyMap<string, string[]> {
  const names = new Map<string, string[]>();
  for (const root of roots) {
    for (const pane of terminalPaneNodes(root)) {
      const title = paneName(pane);
      if (!title) continue;
      const address = pane.content.terminal;
      const existing = names.get(address);
      if (!existing) names.set(address, [title]);
      else if (!existing.includes(title)) existing.push(title);
    }
  }
  return names;
}
