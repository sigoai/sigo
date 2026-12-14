// Stage model (ADR-0028, SIGO-286): shared types, tab keys, two-level tables, and the mutable state a
// `CanvasStage` owns. Split out of canvas-stage.ts so the stage class stays a thin public entry while
// layout, pane registration, painting, shell motion, and transitions live in their own modules.
import type { LayoutNode } from "@sigo/layout/contract";
import type {
  PaneChrome,
  SurfacePane,
  SurfaceRadius,
  TerminalRenderer,
  TerminalRendererSurface,
} from "@sigo/terminal-renderer/client";
import type { TerminalGrid } from "@sigo/terminals/contract";

import type { AnimationPlaybackControls } from "../../ui/motion/index.ts";
import type { DividerAccents } from "./divider-accents.ts";
import type { MeasuredInsets, PaneInsetsMemory } from "./pane-insets.ts";
import type { Rect, SplitDraft, TabGeometry } from "./pane-layout.ts";
import type { PresizePlanner, PresizeRun } from "./pane-presize.ts";

/** Input provided to the stage for one tab. */
export interface StageTab {
  readonly root: LayoutNode;
  readonly expanded: string | undefined;
  /** Visible in the foreground (not in the preparation slot or kept in background): only its panes draw on the canvas. */
  readonly presented: boolean;
  /** Tab's tree element (`.workbench-tree`): used to read card gap. Absent for background Tabs laid out from runtime topology alone (ADR-0049). */
  readonly element: HTMLElement | undefined;
}

/** A pane's place in the stage when it registers without DOM (runtime-owned terminals, ADR-0049 decision 1). */
export interface StagePosition {
  readonly tab: TabKey;
  readonly pane: string;
}

/** Interface provided by a pane connection to the stage. */
export interface StagePaneBinding {
  readonly renderer: TerminalRenderer;
  /**
   * Outer viewport (`.terminal-viewport`): measures its insets inside the card and screen origin. Runtime-owned panes register by
   * `position` without one and attach it with `setPaneViewport` while their shell card is mounted.
   */
  readonly viewport?: HTMLElement | undefined;
  /** Stage position for panes registered without a viewport (otherwise read from the viewport's DOM ancestors). */
  readonly position?: StagePosition | undefined;
  /** Cell metrics (0 before the view attaches). */
  cell(): { readonly width: number; readonly height: number };
  /** Local screen scale used for Peek fitted presentation, independent of the PTY grid. */
  screenScale?(): number;
  /** Grid dimensions computed by the layout engine for this pane (sent on every relayout; caller diffs as needed). */
  onGrid(grid: TerminalGrid): void;
  /**
   * Called synchronously in `present()` before canvas relayout when this pane's tab moves to foreground (true) or background (false) during an in-place scene switch.
   * Lets the pane take control via attention and lay out its viewport in the same task so the canvas draws the updated position in this frame (SIGO-290).
   */
  onPresented?(presented: boolean): void;
  /**
   * Pre-size this terminal's PTY to the layout once geometry stabilizes (SIGO-299): resizes background local terminals ahead of time so programs redraw offscreen.
   * Foreground terminals, those held by other devices, and remote computers are skipped by the connection itself.
   */
  presize?: PresizeRun;
  /**
   * If size still mismatches right before switching to this tab (reclaimed by another client, or just attached before pre-sizing): resize to layout and wait for redraw. Returns undefined if already matching.
   * Cancels preparation if `signal` aborts (user clicked elsewhere).
   */
  prepare?(signal: AbortSignal, focused: boolean): Promise<void> | undefined;
}

/** Viewport position inside a card: distances from viewport content box to card edges, and screen origin relative to viewport content box (CSS pixels). */
export interface StagePane extends Omit<StagePaneBinding, "viewport"> {
  /** Viewport of the mounted shell card; undefined while the pane's Tab has no DOM. */
  viewport: HTMLElement | undefined;
  /** Pane id in the layout. */
  readonly pane: string;
  /** Owning tab. */
  readonly tab: TabKey;
  insets: MeasuredInsets | undefined;
  lastScale: number;
  /** Card element whose computed corner radius was cached (avoids getComputedStyle on relayout hot paths). */
  cardElement?: HTMLElement;
  cardRadius?: SurfaceRadius;
  /** Most recently measured cell metrics (hidden views cannot measure cells and reuse this). */
  lastCell?: { width: number; height: number };
  observing: boolean;
  readonly observer: ResizeObserver;
  /** Canvas host inline offset (follow-bottom, scrollback) changed: cell origin moves accordingly. */
  readonly shifts: MutationObserver;
}

export interface TabState extends Omit<StageTab, "presented"> {
  presented: boolean;
  /** Visibility last reported by React (when different from `presented`, `present()` switched in place and React has not caught up yet). */
  reported: boolean;
  readonly drafts: Map<string, SplitDraft>;
  geometry: TabGeometry | undefined;
  gap: number;
}

/** Actual main-axis sizes and lower bounds on both sides of a divider (CSS pixels). */
export interface DividerMeasure {
  /** Both sides are arranged vertically (a column, or a stacked row on narrow screens). */
  readonly vertical: boolean;
  readonly before: number;
  readonly after: number;
  readonly minBefore: number;
  readonly minAfter: number;
}

/** Readings from one relayout pass (for per-frame sampling and dev instrumentation). */
export interface StageReport {
  readonly seq: number;
  readonly width: number;
  readonly height: number;
  readonly panes: number;
}

/** Options for an explicit pane position transition (FLIP). */
export interface PaneTransitionOptions {
  /** Target layout tree to adopt before animating (avoids an intermediate synchronous grid report). */
  readonly root?: LayoutNode;
  /** Target zoomed pane id to adopt alongside `root`. */
  readonly expanded?: string | undefined;
  /** Called once the transition settles (or immediately when reduced motion skips interpolation). */
  readonly onComplete?: () => void;
}

export interface PaneTransition {
  readonly from: ReadonlyMap<string, Rect>;
  /** Pre-transition card rects preserved across interruptions so terminal content scale stays continuous. */
  readonly baseRects: ReadonlyMap<string, Rect>;
  /** Interpolated pane rects of the latest painted frame (starting point if interrupted). */
  current: Map<string, Rect>;
  progress: number;
  controls: AnimationPlaybackControls | undefined;
  readonly onComplete: (() => void) | undefined;
}

export const NARROW = "(max-width: 680px)";
export const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

/**
 * Key for a tab on the stage: Space and Tab id pair. The same pair always yields the same interned object, so it works directly as a Map key and effect dependency.
 * The intern table grows only with tabs seen in the window.
 */
export interface TabKey {
  readonly space: string;
  readonly tab: string;
}

const tabKeys = new Map<string, Map<string, TabKey>>();

export function tabKey(space: string, tab: string): TabKey {
  let tabs = tabKeys.get(space);
  if (!tabs) {
    tabs = new Map();
    tabKeys.set(space, tabs);
  }
  let key = tabs.get(tab);
  if (!key) {
    key = Object.freeze({ space, tab });
    tabs.set(tab, key);
  }
  return key;
}

/** Two-level keyed table: tab -> id within tab -> value. */
export class TabTable<K, V> {
  readonly #tabs = new Map<TabKey, Map<K, V>>();

  get(tab: TabKey, key: K): V | undefined {
    return this.#tabs.get(tab)?.get(key);
  }

  set(tab: TabKey, key: K, value: V): void {
    let entries = this.#tabs.get(tab);
    if (!entries) {
      entries = new Map();
      this.#tabs.set(tab, entries);
    }
    entries.set(key, value);
  }

  delete(tab: TabKey, key: K): void {
    const entries = this.#tabs.get(tab);
    if (!entries?.delete(key) || entries.size) return;
    this.#tabs.delete(tab);
  }

  *valuesIn(tab: TabKey): IterableIterator<V> {
    const entries = this.#tabs.get(tab);
    if (entries) yield* entries.values();
  }

  *values(): IterableIterator<V> {
    for (const entries of this.#tabs.values()) yield* entries.values();
  }

  *entries(): IterableIterator<[TabKey, K, V]> {
    for (const [tab, entries] of this.#tabs)
      for (const [key, value] of entries) yield [tab, key, value];
  }

  clear(): void {
    this.#tabs.clear();
  }
}

/** Divider key within a tab: owning split and index. */
export function dividerKey(splitId: string, index: number) {
  return `${index}:${splitId}`;
}

export const DEFAULT_GAP = 6;

/** Stage position of a mounted viewport, read from its card and Tab tree ancestors. */
export function positionOf(viewport: HTMLElement): StagePosition | undefined {
  const pane = viewport.closest<HTMLElement>("[data-layout-pane]")?.dataset.layoutPane;
  const tree = viewport.closest<HTMLElement>("[data-scene-tab]");
  const space = tree?.dataset.sceneSpace;
  const tabId = tree?.dataset.sceneTab;
  if (!pane || !space || !tabId) return undefined;
  return { tab: tabKey(space, tabId), pane };
}

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && (window.matchMedia?.(REDUCED_MOTION).matches ?? false);
}

/** Mutable state owned by one mounted stage; modules in this folder operate on it through free functions. */
export interface StageState {
  readonly element: HTMLElement;
  readonly surface: TerminalRendererSurface;
  readonly tabs: Map<TabKey, TabState>;
  readonly leaves: TabTable<string, HTMLElement>;
  readonly dividers: TabTable<string, HTMLElement>;
  readonly panes: TabTable<string, StagePane>;
  /** Tab roots of the runtime topology (ADR-0049): kept laid out for grids and presize even when no shell DOM is mounted. */
  background: ReadonlyMap<TabKey, LayoutNode>;
  /** Card gap last read per density tier, borrowed by background Tabs that have no tree element to read. */
  readonly gaps: Map<string, number>;
  readonly observer: ResizeObserver;
  readonly insets: PaneInsetsMemory;
  /** Structured title bar content published by each pane's card (SIGO-529). */
  readonly paneChrome: TabTable<string, PaneChrome>;
  /** Divider accent line opacity from hover, drag, and keyboard focus (SIGO-352). */
  readonly accents: DividerAccents;
  /** Currently dragged source pane painted with the 55% `--surface-ground` dim wash on the single canvas (SIGO-436). */
  dimmed: { readonly tab: TabKey; readonly pane: string } | undefined;
  /** Pending animation frame following a divider accent line fade. */
  fadeFrame: number;
  /** Theme switches swap the chrome tokens: `applyAppearance` toggles the root `.dark` class whenever the resolved theme changes. */
  readonly theme: MutationObserver;
  scheme: "dark" | "light" | undefined;
  /** Pane placements of the last relayout (reused when only title bars repaint). */
  placements: SurfacePane[];
  /** Waiting for (or past) the first frame with title bars: DOM title bar ink hides only once the canvas shows it. */
  chromeShown: boolean;
  /** Most recently measured cell metrics (all panes share the same font size setting). */
  typicalCell: { width: number; height: number } | undefined;
  size: { width: number; height: number };
  /** Whether the previous relayout was narrow (rows also stack vertically). */
  stackRows: boolean;
  seq: number;
  active: boolean;
  disposed: boolean;
  sidebarDeferred: boolean;
  shellMotionActive: boolean;
  shellMotionSkipped: boolean;
  shellMaxWidth: number;
  shellHorizontalInset: number;
  readonly transitions: Map<TabKey, PaneTransition>;
  readonly presize: PresizePlanner<StagePane>;
  /** Most recent relayout pass (read by per-frame sampling). */
  last: StageReport | undefined;
}

/** Whether a tab is currently presented on the stage. */
export function isPresented(state: StageState, tab: TabKey): boolean {
  return state.tabs.get(tab)?.presented === true;
}
