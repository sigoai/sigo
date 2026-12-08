import { TAB_NAVIGATION_ACTIONS, type PANE_NAVIGATION_ACTIONS } from "@sigo/keymap";

export type TabNavigationAction = (typeof TAB_NAVIGATION_ACTIONS)[number];
export type PaneNavigationAction = (typeof PANE_NAVIGATION_ACTIONS)[number];

type PaneDirection = Exclude<PaneNavigationAction, "previous-pane" | "next-pane">;
type PaneBounds = Pick<DOMRectReadOnly, "left" | "right" | "top" | "bottom">;
export type VisiblePane = { id: string; bounds: PaneBounds };

function step(ids: readonly string[], current: string, offset: number) {
  const index = ids.indexOf(current);
  if (index < 0 || ids.length < 2) return;
  return ids[(index + offset + ids.length) % ids.length];
}

export function tabNavigationTarget(
  ids: readonly string[],
  current: string,
  action: TabNavigationAction,
): string | undefined {
  if (action === "previous-tab" || action === "next-tab")
    return step(ids, current, action === "previous-tab" ? -1 : 1);
  const target =
    action === "select-last-tab" ? ids.at(-1) : ids[TAB_NAVIGATION_ACTIONS.indexOf(action) - 2];
  return target === current ? undefined : target;
}

function directionalDistance(from: PaneBounds, to: PaneBounds, direction: PaneDirection) {
  const horizontal = direction === "focus-pane-left" || direction === "focus-pane-right";
  const [start, end, candidateStart, candidateEnd] = horizontal
    ? [from.top, from.bottom, to.top, to.bottom]
    : [from.left, from.right, to.left, to.right];
  if (candidateEnd <= start || candidateStart >= end) return;
  const distance = {
    "focus-pane-left": from.left - to.right,
    "focus-pane-right": to.left - from.right,
    "focus-pane-up": from.top - to.bottom,
    "focus-pane-down": to.top - from.bottom,
  }[direction];
  return distance >= 0 ? distance : undefined;
}

/** Input order follows the visible layout tree; ties keep the first candidate. */
export function paneNavigationTarget(
  panes: readonly VisiblePane[],
  current: string,
  action: PaneNavigationAction,
): string | undefined {
  if (action === "previous-pane" || action === "next-pane")
    return step(
      panes.map(({ id }) => id),
      current,
      action === "previous-pane" ? -1 : 1,
    );
  const from = panes.find(({ id }) => id === current);
  if (!from) return;
  let best: { id: string; distance: number } | undefined;
  for (const pane of panes) {
    if (pane.id === current) continue;
    const distance = directionalDistance(from.bounds, pane.bounds, action);
    if (distance !== undefined && (!best || distance < best.distance))
      best = { id: pane.id, distance };
  }
  return best?.id;
}
