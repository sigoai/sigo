import type { LayoutNode } from "@sigo/layout/contract";

/** When a result matched a Pane name, look for that name in the latest layout before opening. */
export interface NamedPanePreference {
  readonly name: string;
  /** Scopes the match when searching inside a Space. */
  readonly spaceId?: string | undefined;
}

export function paneName(node: LayoutNode): string | undefined {
  return node.title?.trim() || undefined;
}

/** Collect the names of the Panes in the given trees, grouped by terminal address. */
export function terminalPaneNames(roots: readonly LayoutNode[]): ReadonlyMap<string, string[]> {
  const names = new Map<string, string[]>();
  function visit(node: LayoutNode) {
    if (node.type === "row" || node.type === "column") {
      node.children?.forEach(visit);
      return;
    }
    const address = node.type === "block" && node.content?.terminal;
    const title = paneName(node);
    if (!address || !title) return;
    const existing = names.get(address);
    if (!existing) names.set(address, [title]);
    else if (!existing.includes(title)) existing.push(title);
  }
  roots.forEach(visit);
  return names;
}
