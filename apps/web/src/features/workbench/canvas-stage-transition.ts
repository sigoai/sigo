// Explicit pane position transitions (FLIP, SIGO-435 / Decision 0082) for the single-canvas stage:
// interpolate DOM leaves, canvas clips, content scale, and title bars while deferring PTY grid reports
// until settled, and continue smoothly when interrupted. Also owns divider drag drafts because a drag
// cancels any transition on the same tab.
import type { AnimationPlaybackControls } from "../../ui/motion/index.ts";
import { animate, transitions } from "../../ui/motion/index.ts";
import type { Rect } from "./pane-layout.ts";
import { storedWeights } from "./pane-layout.ts";
import {
  prefersReducedMotion,
  type PaneTransition,
  type PaneTransitionOptions,
  type StageState,
  type TabKey,
} from "./canvas-stage-model.ts";
import { findNode, sameRect } from "./canvas-stage-geometry.ts";
import { computeTabGeometry, relayout } from "./canvas-stage-layout.ts";

/**
 * Explicitly transition panes in `tab` from `fromRects` to their computed layout geometry (FLIP, SIGO-435 / Decision 0082).
 * Interpolates DOM leaves, canvas clips, content scale, and title bars every frame while deferring PTY grid reports until settled.
 * Interrupting an active transition smoothly continues from each pane's current interpolated rect without jumping or reporting a premature grid.
 * Under `prefers-reduced-motion: reduce`, skips interpolation and settles immediately.
 */
export function transitionPanes(
  state: StageState,
  tab: TabKey,
  fromRects: ReadonlyMap<string, Rect>,
  options?: PaneTransitionOptions,
): void {
  if (state.disposed) return;
  const tabState = state.tabs.get(tab);
  if (!tabState) return;
  const previous = cancelTransition(state, tab);
  if (options?.root !== undefined || (options !== undefined && "expanded" in options)) {
    state.tabs.set(tab, {
      ...tabState,
      root: options.root ?? tabState.root,
      expanded: "expanded" in options ? options.expanded : tabState.expanded,
      geometry: undefined,
    });
  }
  if (prefersReducedMotion()) {
    relayout(state, true);
    options?.onComplete?.();
    return;
  }
  const target = computeTabGeometry(state, tab);
  if (!target) {
    relayout(state, true);
    options?.onComplete?.();
    return;
  }
  const effectiveFrom = new Map<string, Rect>();
  const baseRects = new Map<string, Rect>();
  let moved = false;
  for (const [pane, toRect] of target.panes) {
    const prevCurrent = previous?.current.get(pane);
    const fromRect = prevCurrent ?? fromRects.get(pane);
    if (!fromRect) continue;
    effectiveFrom.set(pane, fromRect);
    baseRects.set(pane, previous?.baseRects.get(pane) ?? fromRect);
    if (!sameRect(fromRect, toRect)) moved = true;
  }
  if (!moved) {
    relayout(state, true);
    options?.onComplete?.();
    return;
  }
  const transition: PaneTransition = {
    from: effectiveFrom,
    baseRects,
    current: new Map(effectiveFrom),
    progress: 0,
    controls: undefined,
    onComplete: options?.onComplete,
  };
  state.transitions.set(tab, transition);
  relayout(state, false);
  let controls: AnimationPlaybackControls | undefined;
  controls = animate(0, 1, {
    ...transitions.slow,
    onUpdate: (progress) => {
      if (state.disposed || state.transitions.get(tab) !== transition) return;
      transition.progress = progress;
      relayout(state, false);
    },
    onComplete: () => {
      if (state.disposed || state.transitions.get(tab) !== transition) return;
      state.transitions.delete(tab);
      relayout(state, true);
      transition.onComplete?.();
    },
  });
  if (state.transitions.get(tab) === transition) {
    transition.controls = controls;
  }
}

export function cancelTransition(
  state: StageState,
  tab: TabKey,
): PaneTransition | undefined {
  const active = state.transitions.get(tab);
  if (!active) return undefined;
  state.transitions.delete(tab);
  active.controls?.stop();
  return active;
}

/** Divider drag draft: synchronously relayout (cards, canvas, and grids update in the same pointermove). */
export function setDraft(
  state: StageState,
  tab: TabKey,
  splitId: string,
  weights: readonly number[],
): void {
  const tabState = state.tabs.get(tab);
  const node = tabState && findNode(tabState.root, splitId);
  if (!tabState || !node) return;
  cancelTransition(state, tab);
  tabState.drafts.set(splitId, { base: storedWeights(node), weights });
  relayout(state);
}
