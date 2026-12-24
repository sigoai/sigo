/** Terminals this page keeps connected at the same time, the ones in view included. */
export const MAX_MOUNTED_TERMINALS = 12;
/** Terminals kept behind the tab in front, so that going back to them shows no wait. */
export const MAX_HIDDEN_TERMINALS = 8;

export interface MountableTab {
  readonly tabId: string;
  /** How many terminals its panes show. */
  readonly terminals: number;
}

/**
 * The tabs to keep mounted. `recent` starts with the tab in front, which always is; the others
 * follow as whole tabs, the last shown first, until the first one that does not fit.
 */
export function mountedTabs(recent: readonly MountableTab[]): readonly string[] {
  const [front, ...behind] = recent;
  if (!front) return [];
  const room = Math.min(MAX_HIDDEN_TERMINALS, MAX_MOUNTED_TERMINALS - front.terminals);
  const kept = [front.tabId];
  let hidden = 0;
  for (const { tabId, terminals } of behind) {
    hidden += terminals;
    if (hidden > room) break;
    kept.push(tabId);
  }
  return kept;
}
