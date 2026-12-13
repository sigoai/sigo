// Tab lifecycle on the single-canvas stage: mount/visibility bookkeeping, in-place foreground
// presentation (SIGO-290), runtime-topology background tabs (ADR-0049), and workbench layer
// parking/unparking (SIGO-299, SIGO-462). Layout and painting are delegated to sibling modules.
import type { LayoutNode } from "@sigo/layout/contract";

import { DEFAULT_GAP, type StageState, type StageTab, type TabKey } from "./canvas-stage-model.ts";
import type { SplitDraft } from "./pane-layout.ts";
import { densityOf, readGap } from "./canvas-stage-geometry.ts";
import { relayout } from "./canvas-stage-layout.ts";
import { syncTabObservers } from "./canvas-stage-panes.ts";
import { cancelTransition } from "./canvas-stage-transition.ts";

export function setTab(state: StageState, key: TabKey, tab: StageTab): void {
  const previous = state.tabs.get(key);
  // Adopt visibility only when React's own value changed: after `present()` switches scenes in place, React still reports the stale value before its deferred selection re-render,
  // so it must not pull the screen back to the old scene (SIGO-290).
  const reported = tab.presented;
  const presented = previous && previous.reported === reported ? previous.presented : reported;
  const drafts = previous?.drafts ?? new Map<string, SplitDraft>();
  const gap =
    previous && previous.element === tab.element && previous.root === tab.root
      ? previous.gap
      : gapFor(state, tab.root, tab.element);
  if (
    previous &&
    previous.root === tab.root &&
    previous.expanded === tab.expanded &&
    previous.presented === presented &&
    previous.element === tab.element &&
    previous.gap === gap
  ) {
    previous.reported = reported;
    return;
  }
  state.tabs.set(key, { ...tab, presented, reported, drafts, gap, geometry: undefined });
  syncTabObservers(state, key);
  relayout(state);
}

/**
 * In-place workbench scene switch (SIGO-290): synchronously brings `key` to the foreground inside the click handler -- tab tree visibility and canvas layout update in the same task,
 * and when React subsequently re-renders for the updated selection it matches (`setTab` compares equal and skips relayout). Passing `undefined` hides all tabs (switching to an empty Space).
 */
export function present(state: StageState, key: TabKey | undefined): void {
  const wasInactive = !state.active;
  if (wasInactive) {
    state.active = true;
    state.presize.setActive(true);
    const layer = state.element.closest<HTMLElement>(".workbench-layer[data-layer-hidden]");
    if (layer) {
      layer.removeAttribute("data-layer-hidden");
      layer.inert = false;
      layer.removeAttribute("aria-hidden");
    }
    state.surface.setParked(false);
  }
  const changed = new Map<TabKey, boolean>();
  for (const [tabKey, tab] of state.tabs) {
    const shown = tabKey === key;
    if (tab.presented !== shown || (wasInactive && shown)) changed.set(tabKey, shown);
    tab.presented = shown;
    const element = tab.element;
    if (!element) continue;
    element.hidden = !shown;
    element.inert = !shown;
    if (shown) element.removeAttribute("aria-hidden");
    else element.setAttribute("aria-hidden", "true");
  }
  // Bind DOM observers on the newly presented tab and unbind them on the tab returning to background before synchronous measurement and relayout.
  for (const tabKey of changed.keys()) {
    syncTabObservers(state, tabKey);
  }
  // Panes moving to foreground synchronously take control and lay out their viewport first (not laid out while hidden), then the canvas relayouts with the updated positions; panes moving to background drop attention.
  for (const [tabKey, shown] of changed) {
    for (const entry of state.panes.valuesIn(tabKey)) {
      entry.onPresented?.(shown);
    }
  }
  relayout(state, true);
}

/**
 * Before switching to `key` (SIGO-299 fallback): resize any terminals in the tab whose dimensions still mismatch and wait for redraws.
 * Only `focusedPane` claims a terminal another viewer leads (the switch is user attention for it alone, ADR-0016).
 * Returns undefined when all match (switches in the same frame); wait timeout is enforced by the caller.
 */
export function prepare(
  state: StageState,
  key: TabKey,
  signal: AbortSignal,
  focusedPane?: string,
): Promise<void> | undefined {
  const waits: Promise<void>[] = [];
  for (const entry of state.panes.values()) {
    if (entry.tab !== key) continue;
    const wait = entry.prepare?.(signal, entry.pane === focusedPane);
    if (wait) waits.push(wait);
  }
  return waits.length ? Promise.all(waits).then(() => undefined) : undefined;
}

/** Pre-sizing priority: current tab, other tabs in the current Space, everything else. */
export function rank(state: StageState, pane: { readonly tab: TabKey }): number {
  const { tab } = pane;
  let presented: TabKey | undefined;
  for (const [key, tabState] of state.tabs) if (tabState.presented) presented = key;
  if (!presented) return 2;
  if (tab === presented) return 0;
  return tab.space === presented.space ? 1 : 2;
}

/**
 * The shell unmounted this Tab's DOM. A Tab still in the runtime topology stays laid out in the background (grids, presize, ready to
 * present in place); any other Tab is forgotten.
 */
export function removeTab(state: StageState, key: TabKey): void {
  cancelTransition(state, key);
  const root = state.background.get(key);
  const previous = state.tabs.get(key);
  if (root && previous) {
    state.tabs.set(key, {
      ...previous,
      root,
      expanded: undefined,
      element: undefined,
      presented: false,
      reported: false,
      geometry: undefined,
    });
    syncTabObservers(state, key);
    relayout(state);
    return;
  }
  if (state.tabs.delete(key)) {
    syncTabObservers(state, key);
    relayout(state);
  }
}

/**
 * Runtime topology (ADR-0049 decision 1): every Tab of this stage's core with its layout root. Tabs without shell DOM are laid out in
 * the background from this alone; Tabs the shell mounted keep the shell's root and zoom until it unmounts them.
 */
export function setBackgroundTabs(state: StageState, roots: ReadonlyMap<TabKey, LayoutNode>): void {
  if (state.disposed) return;
  const previous = state.background;
  state.background = roots;
  let changed = false;
  for (const [key, root] of roots) {
    const tab = state.tabs.get(key);
    if (tab?.element) continue;
    if (tab && tab.root === root) continue;
    changed = true;
    state.tabs.set(key, {
      root,
      expanded: undefined,
      element: undefined,
      presented: tab?.presented ?? false,
      reported: tab?.reported ?? false,
      drafts: tab?.drafts ?? new Map(),
      gap: gapFor(state, root, undefined),
      geometry: undefined,
    });
  }
  for (const key of previous.keys()) {
    if (roots.has(key)) continue;
    const tab = state.tabs.get(key);
    if (!tab || tab.element) continue;
    cancelTransition(state, key);
    state.tabs.delete(key);
    changed = true;
  }
  if (changed) relayout(state, false);
}

/** Card gap of a Tab: read from its tree when mounted (cached per density tier), otherwise borrowed from the same tier. */
function gapFor(state: StageState, root: LayoutNode, element: HTMLElement | undefined): number {
  const tier = element?.dataset.panes ?? densityOf(root);
  if (!element) return state.gaps.get(tier) ?? DEFAULT_GAP;
  const gap = readGap(element);
  state.gaps.set(tier, gap);
  return gap;
}

/**
 * Stage's workbench layer hidden (standalone terminal page, another core or computer active) or shown (SIGO-299, SIGO-462):
 * while hidden, park the surface onto a 1x1 target, dispose cached chrome textures, detach DOM observers, and pause background presizing;
 * when shown, unpark and relayout synchronously in the same commit.
 */
export function setActive(state: StageState, active: boolean): void {
  if (state.disposed || state.active === active) return;
  state.active = active;
  state.presize.setActive(active);
  if (!active) {
    cancelAnimationFrame(state.fadeFrame);
    state.fadeFrame = 0;
    for (const [tabKey, tab] of state.tabs) {
      syncTabObservers(state, tabKey);
      if (!tab.presented) continue;
      for (const entry of state.panes.valuesIn(tabKey)) {
        entry.onPresented?.(false);
      }
    }
    state.placements = [];
    state.surface.setParked(true);
    return;
  }
  state.surface.setParked(false);
  for (const [tabKey, tab] of state.tabs) {
    syncTabObservers(state, tabKey);
    if (!tab.presented) continue;
    for (const entry of state.panes.valuesIn(tabKey)) {
      entry.onPresented?.(true);
    }
  }
  relayout(state, true);
}

/**
 * Defer reporting PTY grid changes while the shell sidebar animates (ADR-0010 Addendum): cards and canvas keep repositioning every frame,
 * while foreground terminals receive one final resize when the transition settles instead of a per-frame SIGWINCH burst.
 */
export function setGridDeferred(state: StageState, deferred: boolean): void {
  if (state.sidebarDeferred === deferred) return;
  state.sidebarDeferred = deferred;
  if (!deferred) relayout(state, true);
}

