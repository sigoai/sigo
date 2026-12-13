// Pane registry and DOM observers for the single-canvas stage: shell cards and dividers register here,
// viewports attach/detach, and grid prediction sizes a parser before its pane registers. Observers
// follow only the presented tab; background tabs keep their sessions alive through the runtime.
import type { TerminalGrid } from "@sigo/terminals/contract";

import { paneChrome } from "./pane-insets.ts";
import { paneGridFor } from "./pane-layout.ts";
import {
  dividerKey,
  isPresented,
  positionOf,
  type StagePane,
  type StagePaneBinding,
  type StagePosition,
  type StageState,
  type TabKey,
} from "./canvas-stage-model.ts";
import { effectivePaneRects, place } from "./canvas-stage-geometry.ts";
import { measurePane, relayout } from "./canvas-stage-layout.ts";

export function registerLeaf(
  state: StageState,
  tab: TabKey,
  pane: string,
  element: HTMLElement | null,
): void {
  const previous = state.leaves.get(tab, pane);
  if (!element) {
    if (previous) state.leaves.delete(tab, pane);
    return;
  }
  state.leaves.set(tab, pane, element);
  const rect = state.tabs.get(tab)?.geometry?.panes.get(pane);
  if (rect) place(element, rect);
}

export function registerDivider(
  state: StageState,
  tab: TabKey,
  splitId: string,
  index: number,
  element: HTMLElement | null,
): void {
  const key = dividerKey(splitId, index);
  const previous = state.dividers.get(tab, key);
  if (previous && previous !== element) releaseDivider(state, previous);
  if (!element) {
    state.dividers.delete(tab, key);
    return;
  }
  state.dividers.set(tab, key, element);
  state.accents.attach(element);
  const divider = state.tabs
    .get(tab)
    ?.geometry?.dividers.find((item) => item.splitId === splitId && item.index === index);
  if (divider) place(element, divider.rect);
}

/**
 * Stop tracking a divider's accent once it is no longer registered anywhere. Callback refs unregister and re-register the same element on
 * every render, so this waits a microtask: the accent state survives (hover cannot be re-read reliably until the pointer moves again).
 */
function releaseDivider(state: StageState, element: HTMLElement) {
  queueMicrotask(() => {
    for (const registered of state.dividers.values()) if (registered === element) return;
    state.accents.detach(element);
  });
}

/** Bind a pane connection to the surface: locate its layout position from the card containing the viewport. Returns an unregister function. */
export function registerPane(
  state: StageState,
  binding: StagePaneBinding,
): (() => void) | undefined {
  const position = binding.position ?? (binding.viewport && positionOf(binding.viewport));
  if (!position) return undefined;
  const { tab, pane } = position;
  const remeasure = () => {
    if (state.shellMotionActive) return;
    if (state.panes.get(tab, pane) === entry && measurePane(state, entry)) relayout(state, false);
  };
  const observer = new ResizeObserver(remeasure);
  const shifts = new MutationObserver(remeasure);
  const entry: StagePane = {
    ...binding,
    viewport: binding.viewport,
    pane,
    tab,
    insets: undefined,
    lastScale: 1,
    observing: false,
    observer,
    shifts,
  };
  state.panes.set(tab, pane, entry);
  const presented = isPresented(state, tab);
  observePane(entry, state.active && presented);
  if (presented || (binding.viewport?.clientWidth ?? 0) > 0) measurePane(state, entry);
  relayout(state);
  return () => {
    observePane(entry, false);
    if (state.panes.get(tab, pane) === entry) state.panes.delete(tab, pane);
    state.presize.forget(entry);
    relayout(state);
  };
}

/**
 * Attach or detach the shell viewport of a pane registered by position (its card mounted or unmounted): DOM observers and inset
 * measurement follow, and the canvas relayouts in the same task.
 */
export function setPaneViewport(
  state: StageState,
  tab: TabKey,
  pane: string,
  viewport: HTMLElement | undefined,
): void {
  const entry = state.panes.get(tab, pane);
  if (!entry || entry.viewport === viewport) return;
  observePane(entry, false);
  entry.viewport = viewport;
  if (!viewport) return;
  const presented = isPresented(state, tab);
  observePane(entry, state.active && presented);
  if (presented || viewport.clientWidth > 0) measurePane(state, entry);
  relayout(state, false);
}

/**
 * Grid the layout would give the pane around `viewport` before it registers (ADR-0049 decision 4): its parser worker sizes the first
 * screen buffer to it instead of the unheld 200x120 grid. Undefined until the pane's tab is laid out and a cell size is known.
 */
export function predictGrid(
  state: StageState,
  at: HTMLElement | StagePosition,
): TerminalGrid | undefined {
  const position = at instanceof HTMLElement ? positionOf(at) : at;
  if (!position) return undefined;
  const { tab: key, pane } = position;
  const tab = state.tabs.get(key);
  const rect = tab && effectivePaneRects(state, key, tab)?.get(pane);
  const cell = state.typicalCell;
  if (!rect || !cell) return undefined;
  const insets = state.insets.insetsFor(
    state.panes.get(key, pane)?.insets,
    paneChrome(state.leaves.get(key, pane) ?? null),
  );
  if (!insets) return undefined;
  return paneGridFor(
    {
      width: Math.max(0, rect.width - insets.left - insets.right),
      height: Math.max(0, rect.height - insets.top - insets.bottom),
    },
    cell,
  );
}

export function observePane(entry: StagePane, active: boolean): void {
  const viewport = entry.viewport;
  if (active && viewport) {
    if (entry.observing) return;
    entry.observing = true;
    entry.observer.observe(viewport);
    // Placeholder canvas resizes with rows/cols; host style (inline offset) changes also require re-measuring the origin.
    const marker = viewport.querySelector("canvas[data-surface-pane]");
    if (marker) entry.observer.observe(marker);
    entry.shifts.observe(viewport, {
      attributes: true,
      attributeFilter: ["style"],
      subtree: true,
    });
    return;
  }
  if (!entry.observing) return;
  entry.observing = false;
  entry.observer.disconnect();
  entry.shifts.disconnect();
}

export function syncTabObservers(state: StageState, tab: TabKey): void {
  const active = !state.disposed && state.active && isPresented(state, tab);
  for (const entry of state.panes.valuesIn(tab)) {
    observePane(entry, active);
  }
}
