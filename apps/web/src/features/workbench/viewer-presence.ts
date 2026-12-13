import type { ControlHolder } from "@sigo/terminals/contract";

import { holderName } from "./pane-status.ts";

// G7 (SIGO-115, decision 0063): tab bar "<Device> is observing" indicator.
// Presence projections are delivered by the environment (Host daemon or desktop host) alongside trusted viewer control events,
// giving each pane the other observers besides itself; the tab bar combines observers across panes in the selected tab.

/** Merge observer display names across panes in the selected tab, deduplicated in order of appearance. */
export function viewerNames(
  viewers: Iterable<readonly ControlHolder[]>,
  desktop: boolean,
): string[] {
  const names = new Set<string>();
  for (const pane of viewers) for (const viewer of pane) names.add(holderName(viewer, desktop));
  return [...names];
}

/** "iPhone is observing", "iPhone and iPad are observing", "iPhone and 2 other devices are observing"; undefined if empty. */
export function viewersLabel(names: readonly string[]): string | undefined {
  const [first, second] = names;
  if (!first) return undefined;
  if (names.length === 1) return `${first} is observing`;
  if (names.length === 2 && second) return `${first} and ${second} are observing`;
  return `${first} and ${names.length - 1} other devices are observing`;
}
