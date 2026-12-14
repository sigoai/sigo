// Layout pass of the single-canvas stage (ADR-0028, SIGO-286): one engine pass computes pane geometry
// for every mounted tab, writes DOM card/divider positions, reports grids, and hands placements to the
// canvas. Also owns viewport measurement and divider drag measurement. No React.
import type { SurfacePane } from "@sigo/terminal-renderer/client";

import { effectivePaneRects, lerpRect, paneScaleFor, place } from "./canvas-stage-geometry.ts";
import {
  NARROW,
  TabTable,
  type DividerMeasure,
  type StagePane,
  type StageState,
  type TabKey,
  type TabState,
} from "./canvas-stage-model.ts";
import { placeDivider, present } from "./canvas-stage-paint.ts";
import {
  cardElementFor,
  clipRadiusFor,
  paneChrome,
  readCardRadius,
  samePaneInsets,
  type PaneInsets,
} from "./pane-insets.ts";
import {
  dividerMinimums,
  paneGridFor,
  layoutTab,
  type Rect,
  type TabGeometry,
} from "./pane-layout.ts";
import { MIN_PANE_PIXELS } from "./split-weights.ts";
import { minimumViewportSize } from "./terminal-viewport.ts";

/** Measure viewport position inside its card (only while actually laid out); returns true if changed. */
export function measurePane(state: StageState, entry: StagePane): boolean {
  const viewport = entry.viewport;
  const leaf = viewport?.closest<HTMLElement>("[data-layout-pane]");
  if (!viewport || !leaf || !viewport.isConnected || !viewport.clientWidth) return false;
  const card = leaf.getBoundingClientRect();
  const box = viewport.getBoundingClientRect();
  const left = box.left + viewport.clientLeft;
  const top = box.top + viewport.clientTop;
  const marker = viewport.querySelector("canvas[data-surface-pane]")?.getBoundingClientRect();
  const cardElement = cardElementFor(leaf);
  if (entry.cardElement !== cardElement || !entry.cardRadius) {
    entry.cardElement = cardElement;
    entry.cardRadius = readCardRadius(cardElement);
  }
  const edges = {
    left: left - card.left,
    top: top - card.top,
    right: card.right - (left + viewport.clientWidth),
    bottom: card.bottom - (top + viewport.clientHeight),
  };
  const radius = clipRadiusFor(entry.cardRadius, edges);
  const next: PaneInsets = {
    ...edges,
    originX: marker ? marker.left - left : 8,
    originY: marker ? marker.top - top : 8,
    ...(radius && { radius }),
  };
  const chrome = paneChrome(leaf);
  state.insets.measured(chrome, next);
  const scale = entry.screenScale?.() ?? 1;
  const changed = scale !== entry.lastScale;
  entry.lastScale = scale;
  if (entry.insets?.chrome === chrome && samePaneInsets(entry.insets.insets, next)) return changed;
  entry.insets = { chrome, insets: next };
  return true;
}

/**
 * Narrow screen floor of each terminal pane (SIGO-354): its card chrome around the viewport plus a viewport of two whole cells, as for divider
 * drags. Read before any card position is written, so the layout pass still reads layout once.
 */
function paneFloors(state: StageState): TabTable<string, number> {
  const floors = new TabTable<string, number>();
  for (const entry of state.panes.values()) {
    const insets = state.insets.insetsFor(
      entry.insets,
      paneChrome(state.leaves.get(entry.tab, entry.pane) ?? null),
    );
    if (!insets) continue;
    const viewport = entry.viewport ? minimumViewportSize(entry.viewport, true) : 0;
    floors.set(
      entry.tab,
      entry.pane,
      Math.max(MIN_PANE_PIXELS, Math.ceil(insets.top + insets.bottom + viewport)),
    );
  }
  return floors;
}

function layoutTabGeometry(
  key: TabKey,
  tab: TabState,
  area: {
    readonly width: number;
    readonly height: number;
    readonly dpr: number;
    readonly stackRows: boolean;
  },
  floors: TabTable<string, number> | undefined,
): TabGeometry {
  return layoutTab(
    { root: tab.root, expanded: tab.expanded, drafts: tab.drafts },
    {
      ...area,
      gap: tab.gap,
      ...(floors && { paneFloor: (pane) => floors.get(key, pane) ?? MIN_PANE_PIXELS }),
    },
  );
}

export function computeTabGeometry(state: StageState, key: TabKey): TabGeometry | undefined {
  const tab = state.tabs.get(key);
  if (!tab) return undefined;
  if (state.size.width === 0 && state.size.height === 0) {
    const rect = state.element.getBoundingClientRect();
    state.size = { width: rect.width, height: rect.height };
  }
  const dpr = window.devicePixelRatio || 1;
  const stackRows = window.matchMedia?.(NARROW).matches ?? false;
  const floors = stackRows ? paneFloors(state) : undefined;
  return layoutTabGeometry(key, tab, { ...state.size, dpr, stackRows }, floors);
}

/**
 * Stacked panes that need more height than the stage has (narrow screen) stretch the stage to fit them, so the pane area scrolls the way the
 * flex layout did instead of overlapping cards. It stays set while the panes fit too: clearing it then would shrink the stretched stage and
 * stretch it again on the next relayout.
 */
function fitContent(state: StageState) {
  let needed = 0;
  for (const tab of state.tabs.values())
    if (tab.presented && tab.geometry) needed = Math.max(needed, tab.geometry.minHeight);
  const minHeight = needed > 0 ? `${needed}px` : "";
  if (state.element.style.minHeight !== minHeight) state.element.style.minHeight = minHeight;
}

/** Relayout all tabs at the current stage size; reads stage dimensions first when `measure` is true (e.g. window resize). */
export function relayout(state: StageState, measure = true): void {
  if (state.disposed) return;
  if (measure) {
    const rect = state.element.getBoundingClientRect();
    state.size = { width: rect.width, height: rect.height };
  }
  const dpr = window.devicePixelRatio || 1;
  const stackRows = window.matchMedia?.(NARROW).matches ?? false;
  state.stackRows = stackRows;
  const area = { ...state.size, dpr, stackRows };
  // Measure viewport position inside its card and cell origin only for presented tabs (background tabs are hidden and borrow insets via PaneInsetsMemory).
  if (measure) {
    for (const [key, tab] of state.tabs) {
      if (!tab.presented) continue;
      for (const entry of state.panes.valuesIn(key)) measurePane(state, entry);
    }
  }
  const floors = stackRows ? paneFloors(state) : undefined;
  const placements: SurfacePane[] = [];
  for (const [key, tab] of state.tabs) {
    tab.geometry = layoutTabGeometry(key, tab, area, floors);
    const transition = state.transitions.get(key);
    let paneRects: ReadonlyMap<string, Rect> = tab.geometry.panes;
    if (transition) {
      const interpolated = new Map<string, Rect>();
      for (const [pane, toRect] of tab.geometry.panes) {
        const fromRect = transition.from.get(pane);
        interpolated.set(
          pane,
          fromRect ? lerpRect(fromRect, toRect, transition.progress, dpr) : toRect,
        );
      }
      transition.current = interpolated;
      paneRects = interpolated;
    }
    for (const [pane, rect] of paneRects) {
      const leaf = state.leaves.get(key, pane);
      if (leaf) place(leaf, rect);
    }
    for (const divider of tab.geometry.dividers) placeDivider(state, key, divider);
  }
  fitContent(state);
  for (const [key, tab] of state.tabs) {
    const paneRects = effectivePaneRects(state, key, tab);
    if (!paneRects) continue;
    const transition = state.transitions.get(key);
    const gridDeferred =
      state.sidebarDeferred || state.shellMotionActive || transition !== undefined;
    for (const [pane, rect] of paneRects) {
      const entry = state.panes.get(key, pane);
      // Panes not yet laid out (never-shown background tabs) borrow measured insets from panes with matching chrome (SIGO-296: bottom status bar differs by one bar height),
      // computing grids first so background terminals can pre-size (SIGO-299).
      if (!entry) continue;
      const insets = state.insets.insetsFor(
        entry.insets,
        paneChrome(state.leaves.get(key, pane) ?? null),
      );
      if (!insets) continue;
      const clip = {
        x: rect.x + insets.left,
        y: rect.y + insets.top,
        width: Math.max(0, rect.width - insets.left - insets.right),
        height: Math.max(0, rect.height - insets.top - insets.bottom),
      };
      const scale = transition
        ? paneScaleFor(transition.baseRects.get(pane), insets, clip)
        : entry.lastScale !== 1
          ? { x: entry.lastScale, y: entry.lastScale }
          : undefined;
      if (tab.presented)
        placements.push({
          renderer: entry.renderer,
          clip,
          // Surface origin is specified before its scale. The DOM marker is measured after it.
          origin: { x: insets.originX / entry.lastScale, y: insets.originY / entry.lastScale },
          ...(insets.radius && { radius: insets.radius }),
          ...(scale && { scale }),
        });
      const measured = entry.cell();
      if (measured.width && measured.height) {
        entry.lastCell = measured;
        state.typicalCell = measured;
      }
      // Never-shown panes (cells unmeasurable while view is hidden) borrow another pane's cell metrics (same font size setting),
      // computing grids first so the take-control target is ready immediately on first display (SIGO-290).
      const cell = entry.lastCell ?? state.typicalCell;
      if (!cell) continue;
      if (gridDeferred) continue;
      const grid = paneGridFor(clip, cell);
      entry.onGrid(grid);
      if (entry.presize) state.presize.note(entry, grid, entry.presize);
    }
  }
  if (!state.active) {
    state.placements = [];
    return;
  }
  state.placements = placements;
  state.seq = present(state);
  state.last = {
    seq: state.seq,
    width: state.size.width,
    height: state.size.height,
    panes: placements.length,
  };
}

/**
 * Sizes and lower bounds on both sides of a divider (shared by pointer drag and keyboard resize):
 * sizes come from engine geometry, and lower bounds are computed from the minimum cell grid each
 * pane viewport in either subtree can hold (pane card insets plus two whole cells), without DOM nesting.
 */
export function measureDivider(
  state: StageState,
  tab: TabKey,
  splitId: string,
  index: number,
): DividerMeasure | undefined {
  const tabState = state.tabs.get(tab);
  const geometry = tabState?.geometry;
  const divider = geometry?.dividers.find(
    (item) => item.splitId === splitId && item.index === index,
  );
  if (!tabState || !geometry || !divider) return undefined;
  const { vertical } = divider;
  const minimums = dividerMinimums(
    tabState.root,
    { splitId, index },
    geometry,
    { vertical, stackRows: state.stackRows },
    (pane, size) => {
      const viewport = state.leaves
        .get(tab, pane)
        ?.querySelector<HTMLElement>(".terminal-viewport");
      const box = viewport?.getBoundingClientRect();
      const inner = box && (vertical ? box.height : box.width);
      if (!viewport || !inner) return MIN_PANE_PIXELS;
      return Math.max(MIN_PANE_PIXELS, size - inner + minimumViewportSize(viewport, vertical));
    },
  );
  return minimums && { vertical, before: divider.before, after: divider.after, ...minimums };
}

/** Computed layout position of a pane card (for tests and dev instrumentation). */
export function paneRect(state: StageState, tab: TabKey, pane: string): Rect | undefined {
  return state.tabs.get(tab)?.geometry?.panes.get(pane);
}

/** Read-only pane rects and inner layout bounds for a tab (used by pane drag hit-testing). */
export function tabGeometry(
  state: StageState,
  tab: TabKey,
): { readonly panes: ReadonlyMap<string, Rect>; readonly layout: Rect } | undefined {
  const tabState = state.tabs.get(tab);
  const geometry = tabState?.geometry;
  if (!tabState || !geometry) return undefined;
  const { gap } = tabState;
  return {
    panes: geometry.panes,
    layout: {
      x: gap,
      y: gap,
      width: Math.max(0, state.size.width - 2 * gap),
      height: Math.max(0, Math.max(state.size.height, geometry.minHeight) - 2 * gap),
    },
  };
}
