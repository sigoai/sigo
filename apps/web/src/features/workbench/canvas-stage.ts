// Single-canvas stage (ADR-0028, SIGO-286): one canvas and one layout engine for the workbench main area, React-free.
// - The layout engine (pane-layout.ts) computes pane geometry here for all mounted tabs in the window;
// - In the same relayout pass, it synchronously does three things: writes positions to DOM cards and dividers, hands the complete set of visible-tab pane
//   positions plus their structured title bar content to the single canvas (renderer draws immediately on receipt), and reports each pane's rows/cols to
//   its connection (foreground input-holding terminals resize their PTY immediately).
// - Pane title bars are drawn natively by the renderer in the pane pass (SIGO-529, ADR-0049 decision 2) from design tokens (pane-chrome-tokens.ts) and
//   the structured content each card publishes (`setPaneChrome`): the DOM card frame paints at least one frame after the canvas, so title bar ink left
//   in the DOM trailed the terminal content while dragging; DOM title bars keep layout, semantics, and interaction only. No DOM style is read back.
// - Divider accent lines (hover, drag, keyboard focus) are drawn the same way (SIGO-352): a DOM line trailed the panes by a frame while dragging and
//   covered terminal content on that frame. The DOM divider keeps hit target, cursor, and semantics; divider-accents.ts tracks its state from events.
// - Background-tab terminals do not resize on every relayout: once rows/cols stay unchanged for ~1 s, they are pre-sized to layout (pane-presize.ts, SIGO-299, ADR-0016
//   amended 2026-12-03), isomorphic to herdr-app's fit_hidden_tabs.
// - Relayout triggers: window resize events (at frame start, before layout), stage ResizeObserver (e.g. sidebar collapse), divider dragging (synchronously in pointermove),
//   and tab tree or visibility changes (synchronously in React post-commit layout effect).
// Outside the main area (standalone terminal page), panes still keep their own individual canvas.
//
// This file is the public entry: the stage class composes the model, layout, pane registry, painting, shell
// motion, tab lifecycle, and transition modules in this folder and re-exports their public types.
import type { LayoutNode } from "@sigo/layout/contract";
import type { PaneChrome, TerminalRendererSurface } from "@sigo/terminal-renderer/client";

import { resolvedTheme } from "../settings/appearance.ts";
import { DividerAccents } from "./divider-accents.ts";
import { paneChromeTokens } from "./pane-chrome-tokens.ts";
import { PaneInsetsMemory } from "./pane-insets.ts";
import type { Rect } from "./pane-layout.ts";
import { PresizePlanner } from "./pane-presize.ts";
import type { ShellFrameGeometry, ShellStageObserver } from "./shell-motion.ts";
import {
  TabTable,
  type DividerMeasure,
  type PaneTransitionOptions,
  type StagePane,
  type StagePaneBinding,
  type StagePosition,
  type StageReport,
  type StageState,
  type StageTab,
  type TabKey,
} from "./canvas-stage-model.ts";
import { relayout, measureDivider, paneRect, tabGeometry } from "./canvas-stage-layout.ts";
import {
  predictGrid,
  registerDivider,
  registerLeaf,
  registerPane,
  setPaneViewport,
} from "./canvas-stage-panes.ts";
import { followFade, repaintChrome, setDimmedPane, setPaneChrome } from "./canvas-stage-paint.ts";
import {
  prepare,
  present,
  rank,
  removeTab,
  setActive,
  setBackgroundTabs,
  setGridDeferred,
  setTab,
} from "./canvas-stage-tabs.ts";
import {
  beginShellMotion,
  endShellMotion,
  ensureShellMaxWidth,
  syncShellFrame,
} from "./canvas-stage-shell.ts";
import { setDraft, transitionPanes } from "./canvas-stage-transition.ts";

export type {
  DividerMeasure,
  PaneTransitionOptions,
  StagePaneBinding,
  StagePosition,
  StageReport,
  StageTab,
  TabKey,
} from "./canvas-stage-model.ts";
export { tabKey } from "./canvas-stage-model.ts";

export class CanvasStage implements ShellStageObserver {
  readonly #state: StageState;

  constructor(
    element: HTMLElement,
    surface: TerminalRendererSurface,
    options?: { readonly active?: boolean },
  ) {
    const state: StageState = {
      element,
      surface,
      tabs: new Map(),
      leaves: new TabTable(),
      dividers: new TabTable(),
      panes: new TabTable(),
      background: new Map(),
      gaps: new Map(),
      observer: new ResizeObserver(() => {
        if (state.active && !state.shellMotionActive) relayout(state);
      }),
      insets: new PaneInsetsMemory(),
      paneChrome: new TabTable(),
      accents: new DividerAccents(() => {
        if (!state.active) return;
        repaintChrome(state);
        if (!state.fadeFrame) state.fadeFrame = requestAnimationFrame(() => followFade(state));
      }),
      dimmed: undefined,
      fadeFrame: 0,
      theme: new MutationObserver(() => this.#applyTokens(false)),
      scheme: undefined,
      placements: [],
      chromeShown: false,
      typicalCell: undefined,
      size: { width: 0, height: 0 },
      stackRows: false,
      seq: 0,
      active: options?.active ?? true,
      disposed: false,
      sidebarDeferred: false,
      shellMotionActive: false,
      shellMotionSkipped: false,
      shellMaxWidth: 0,
      shellHorizontalInset: 0,
      transitions: new Map(),
      presize: new PresizePlanner<StagePane>({
        schedule(ms, run) {
          const timer = setTimeout(run, ms);
          return () => clearTimeout(timer);
        },
        rank: (pane) => rank(state, pane),
      }),
      last: undefined,
    };
    this.#state = state;
    state.presize.setActive(state.active);
    surface.attach(element);
    if (!state.active) surface.setParked(true);
    state.observer.observe(element);
    window.addEventListener("resize", this.#onResize);
    this.#applyTokens(false);
    state.theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    document.fonts?.addEventListener("loadingdone", this.#onFonts);
  }

  /** Inject the chrome tokens of the resolved appearance theme (on start and theme switches; `force` re-measures text after web fonts load). */
  #applyTokens(force: boolean) {
    const state = this.#state;
    const scheme = resolvedTheme();
    if (!force && scheme === state.scheme) return;
    state.scheme = scheme;
    state.surface.setChromeTokens(paneChromeTokens(scheme));
  }

  get surface(): TerminalRendererSurface {
    return this.#state.surface;
  }

  /** Window resized: relayout at the start of the frame using the new stage dimensions (one layout read), without waiting for ResizeObserver. */
  readonly #onResize = () => {
    if (this.#state.active && !this.#state.shellMotionActive) relayout(this.#state, true);
  };

  /** Web fonts finished loading: title bars measured and drawn with a fallback font redraw. */
  readonly #onFonts = () => this.#applyTokens(true);

  setTab(key: TabKey, tab: StageTab): void {
    setTab(this.#state, key, tab);
  }

  /**
   * In-place workbench scene switch (SIGO-290): synchronously brings `key` to the foreground inside the click handler -- tab tree visibility and canvas layout update in the same task,
   * and when React subsequently re-renders for the updated selection it matches (`setTab` compares equal and skips relayout). Passing `undefined` hides all tabs (switching to an empty Space).
   */
  present(key: TabKey | undefined): void {
    present(this.#state, key);
  }

  /**
   * Before switching to `key` (SIGO-299 fallback): resize any terminals in the tab whose dimensions still mismatch and wait for redraws.
   * Only `focusedPane` claims a terminal another viewer leads (the switch is user attention for it alone, ADR-0016).
   * Returns undefined when all match (switches in the same frame); wait timeout is enforced by the caller.
   */
  prepare(key: TabKey, signal: AbortSignal, focusedPane?: string): Promise<void> | undefined {
    return prepare(this.#state, key, signal, focusedPane);
  }

  /**
   * The shell unmounted this Tab's DOM. A Tab still in the runtime topology stays laid out in the background (grids, presize, ready to
   * present in place); any other Tab is forgotten.
   */
  removeTab(key: TabKey): void {
    removeTab(this.#state, key);
  }

  /**
   * Runtime topology (ADR-0049 decision 1): every Tab of this stage's core with its layout root. Tabs without shell DOM are laid out in
   * the background from this alone; Tabs the shell mounted keep the shell's root and zoom until it unmounts them.
   */
  setBackgroundTabs(roots: ReadonlyMap<TabKey, LayoutNode>): void {
    setBackgroundTabs(this.#state, roots);
  }

  /**
   * Attach or detach the shell viewport of a pane registered by position (its card mounted or unmounted): DOM observers and inset
   * measurement follow, and the canvas relayouts in the same task.
   */
  setPaneViewport(tab: TabKey, pane: string, viewport: HTMLElement | undefined): void {
    setPaneViewport(this.#state, tab, pane, viewport);
  }

  /**
   * Stage's workbench layer hidden (standalone terminal page, another core or computer active) or shown (SIGO-299, SIGO-462):
   * while hidden, park the surface onto a 1x1 target, dispose cached chrome textures, detach DOM observers, and pause background presizing;
   * when shown, unpark and relayout synchronously in the same commit.
   */
  setActive(active: boolean): void {
    setActive(this.#state, active);
  }

  /**
   * Defer reporting PTY grid changes while the shell sidebar animates (ADR-0010 Addendum): cards and canvas keep repositioning every frame,
   * while foreground terminals receive one final resize when the transition settles instead of a per-frame SIGWINCH burst.
   */
  setGridDeferred(deferred: boolean): void {
    setGridDeferred(this.#state, deferred);
  }

  /**
   * Enter zero-reflow shell motion mode (called by ShellMotionController on frame 0):
   * skips hidden background stages, records this stage's exact horizontal inset relative to the shell main area
   * (preserving standalone `.workbench` padding and banner-adjusted height),
   * pre-allocates the backing canvas to `maxMainWidth`, and defers PTY resize until settled.
   */
  beginShellMotion(maxMainWidth: number, frame: ShellFrameGeometry): void {
    beginShellMotion(this.#state, maxMainWidth, frame);
  }

  /** Monotonically raise the pre-allocated surface width when a mid-flight reversal expands the target stage. */
  ensureShellMaxWidth(maxMainWidth: number): void {
    ensureShellMaxWidth(this.#state, maxMainWidth);
  }

  /**
   * Synchronously commit one shell animation/drag frame in the same rAF tick as DOM transforms.
   * Performs zero DOM layout reads (title bars are laid out by the renderer from structured content) and updates the GPU canvas immediately.
   */
  syncShellFrame(frame: ShellFrameGeometry): void {
    syncShellFrame(this.#state, frame);
  }

  /** Exit shell motion mode and settle exact DOM + PTY grid once. */
  endShellMotion(): void {
    endShellMotion(this.#state);
  }

  /**
   * Explicitly transition panes in `tab` from `fromRects` to their computed layout geometry (FLIP, SIGO-435 / Decision 0082).
   * Interpolates DOM leaves, canvas clips, content scale, and title bars every frame while deferring PTY grid reports until settled.
   * Interrupting an active transition smoothly continues from each pane's current interpolated rect without jumping or reporting a premature grid.
   * Under `prefers-reduced-motion: reduce`, skips interpolation and settles immediately.
   */
  transitionPanes(
    tab: TabKey,
    fromRects: ReadonlyMap<string, Rect>,
    options?: PaneTransitionOptions,
  ): void {
    transitionPanes(this.#state, tab, fromRects, options);
  }

  /** Divider drag draft: synchronously relayout (cards, canvas, and grids update in the same pointermove). */
  setDraft(tab: TabKey, splitId: string, weights: readonly number[]): void {
    setDraft(this.#state, tab, splitId, weights);
  }

  /**
   * Sizes and lower bounds on both sides of a divider (shared by pointer drag and keyboard resize):
   * sizes come from engine geometry, and lower bounds are computed from the minimum cell grid each
   * pane viewport in either subtree can hold (pane card insets plus two whole cells), without DOM nesting.
   */
  measureDivider(tab: TabKey, splitId: string, index: number): DividerMeasure | undefined {
    return measureDivider(this.#state, tab, splitId, index);
  }

  registerLeaf(tab: TabKey, pane: string, element: HTMLElement | null): void {
    registerLeaf(this.#state, tab, pane, element);
  }

  registerDivider(tab: TabKey, splitId: string, index: number, element: HTMLElement | null): void {
    registerDivider(this.#state, tab, splitId, index, element);
  }

  /** Bind a pane connection to the surface: locate its layout position from the card containing the viewport. Returns an unregister function. */
  registerPane(binding: StagePaneBinding): (() => void) | undefined {
    return registerPane(this.#state, binding);
  }

  /** Whether background panes are presized now: false while this stage's workbench layer is hidden (SIGO-524 follow-up M1). */
  get presizing(): boolean {
    return this.#state.active && !this.#state.disposed;
  }

  /**
   * Grid the layout would give the pane around `viewport` before it registers (ADR-0049 decision 4): its parser worker sizes the first
   * screen buffer to it instead of the unheld 200x120 grid. Undefined until the pane's tab is laid out and a cell size is known.
   */
  predictGrid(at: HTMLElement | StagePosition) {
    return predictGrid(this.#state, at);
  }

  /** Relayout all tabs at the current stage size; reads stage dimensions first when `measure` is true (e.g. window resize). */
  relayout(measure = true): void {
    relayout(this.#state, measure);
  }

  /** Structured title bar content for one pane's card (`undefined` when the card unmounts); redraws when it changed. */
  setPaneChrome(tab: TabKey, pane: string, chrome: PaneChrome | undefined): void {
    setPaneChrome(this.#state, tab, pane, chrome);
  }

  /** Computed layout position of a pane card (for tests and dev instrumentation). */
  paneRect(tab: TabKey, pane: string): Rect | undefined {
    return paneRect(this.#state, tab, pane);
  }

  /** Read-only pane rects and inner layout bounds for a tab (used by pane drag hit-testing). */
  tabGeometry(
    tab: TabKey,
  ): { readonly panes: ReadonlyMap<string, Rect>; readonly layout: Rect } | undefined {
    return tabGeometry(this.#state, tab);
  }

  /** Paint or clear the dragged-pane dim wash on the single canvas (Decision 0082). */
  setDimmedPane(tab: TabKey, paneId: string | undefined): void {
    setDimmedPane(this.#state, tab, paneId);
  }

  /** Most recent relayout pass (read by per-frame sampling). */
  get last(): StageReport | undefined {
    return this.#state.last;
  }

  dispose(): void {
    const state = this.#state;
    if (state.disposed) return;
    state.disposed = true;
    for (const transition of state.transitions.values()) transition.controls?.stop();
    state.transitions.clear();
    state.dimmed = undefined;
    state.shellMotionActive = false;
    state.shellMotionSkipped = false;
    state.shellMaxWidth = 0;
    state.shellHorizontalInset = 0;
    window.removeEventListener("resize", this.#onResize);
    cancelAnimationFrame(state.fadeFrame);
    document.fonts?.removeEventListener("loadingdone", this.#onFonts);
    state.observer.disconnect();
    state.theme.disconnect();
    state.accents.dispose();
    state.paneChrome.clear();
    delete state.element.dataset.canvasChrome;
    state.element.style.minHeight = "";
    for (const pane of state.panes.values()) {
      pane.observer.disconnect();
      pane.shifts.disconnect();
    }
    state.panes.clear();
    state.presize.dispose();
    state.surface.dispose();
  }
}
