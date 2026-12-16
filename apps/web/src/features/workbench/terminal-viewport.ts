import type { TerminalHistoryScrollBlock, TerminalView } from "@sigo/terminal-view";

import { withPassiveFocus } from "./local-vt/local-vt-link.ts";
import {
  applyScreenLayout,
  contentPadding,
  historyOffsetAt,
  hostTopPosition,
  registerTerminalView,
  scheduleScrollCommit,
  scrollBottom,
  unregisterTerminalView,
  viewportFitScale,
} from "./terminal-viewport-geometry.ts";
import {
  atFollowScrollTop,
  followScrollTop,
  historyScrollTarget,
  pendingHistoryTop,
  pendingScrollAnchor,
  scrollTargetTop,
  type HistoryRows,
  type HistoryScrollAction,
} from "./terminal-viewport-history.ts";
import { ReadingTracker } from "./terminal-viewport-reading.ts";
import {
  ViewportStatePublisher,
  type TerminalViewportMode,
  type TerminalViewportState,
} from "./terminal-viewport-state.ts";
import { observingWheel, viewportWheel } from "./terminal-viewport-wheel.ts";

export type { HistoryScrollAction } from "./terminal-viewport-history.ts";
export type {
  AttachTerminalViewport,
  TerminalViewportMode,
  TerminalViewportState,
} from "./terminal-viewport-state.ts";
export { minimumViewportSize } from "./terminal-viewport-geometry.ts";

/**
 * Projects history and current screen onto a single native scroll region. Keeps only one screen-sized canvas and draws history rows on demand;
 * zoom and pan stay purely local without calling resize or sending input. PTY cols/rows are still decided by Take control.
 */
export class TerminalViewport {
  readonly #viewport: HTMLElement;
  readonly #host: HTMLElement;
  readonly #content: HTMLElement;
  readonly #terminal: TerminalView;
  readonly #historyRows: HistoryRows;
  readonly #ownsGrid: () => boolean;
  readonly #publisher: ViewportStatePublisher;
  readonly #observer: ResizeObserver;
  readonly #unsubscribe: () => void;
  #original: boolean;
  readonly #responsiveFit: boolean;
  #canFit = false;
  #scale = 1;
  #lastLineHeight = 0;
  #history = 0;
  #offset = 0;
  #following = true;
  #historyScrollBlocked: TerminalHistoryScrollBlock | undefined;
  #syncing = false;
  #frame: number | undefined;
  #targetTop = 0;
  #pendingHistoryPosition = false;
  #pendingHistoryAnchor: { sequence: number; fraction: number } | undefined;
  /** Scrolled upward at the top (counts as at-top even with no scrollable history); cleared on scroll down or return to latest. */
  #pulledTop = false;
  /** Height assigned to scroll content on the most recent layout pass. */
  #contentHeight = 0;
  /** Viewport size the most recent layout pass computed for (SIGO-364). */
  #laidSize = { width: 0, height: 0 };
  /**
   * First non-empty history line currently read at last positioning (recorded only while reviewing). Reflow notices may arrive after the screen
   * switches to the new width (when the old cache is already invalidated), so track continuously at the old width for immediate use on reflow.
   */
  readonly #reading: ReadingTracker;

  constructor(
    viewport: HTMLElement,
    host: HTMLElement,
    terminal: TerminalView,
    fittedScale: number | undefined,
    onChange: (state: TerminalViewportState) => void,
    historyRows: HistoryRows,
    ownsGrid: () => boolean,
    responsiveFit = false,
  ) {
    this.#ownsGrid = ownsGrid;
    this.#responsiveFit = responsiveFit;
    const content = host.closest<HTMLElement>(".terminal-scroll-content");
    if (!content) throw new Error("Terminal view is missing scroll content container.");
    this.#viewport = viewport;
    this.#host = host;
    this.#content = content;
    this.#terminal = terminal;
    this.#historyRows = historyRows;
    registerTerminalView(viewport, terminal);
    this.#original = fittedScale === undefined;
    this.#scale = fittedScale ?? 1;
    this.#publisher = new ViewportStatePublisher(onChange);
    this.#reading = new ReadingTracker({
      viewport,
      historyRows,
      following: () => this.#following,
      cols: () => this.#terminal.cols,
      rows: () => this.#terminal.rows,
      history: () => this.#history,
      lineHeight: () => this.#lineHeight(),
      readingTop: () => viewport.scrollTop,
      restore: (anchor) => {
        this.#pendingHistoryPosition = true;
        this.#pendingHistoryAnchor = anchor;
        this.#layout();
      },
    });
    this.#unsubscribe = terminal.on("scroll", () => {
      if (!this.#syncing) this.#layout();
    });
    this.#observer = new ResizeObserver(() => this.#layout());
    this.#observer.observe(viewport);
    this.#observer.observe(host);
    viewport.addEventListener("scroll", this.#onScroll);
    viewport.addEventListener("wheel", this.#onWheel, { passive: false });
    if (responsiveFit)
      viewport.addEventListener("wheel", this.#onObservingWheel, { capture: true, passive: false });
    this.#layout();
  }

  screenScale(): number {
    return this.#scale;
  }

  setMode(mode: TerminalViewportMode): number | undefined {
    this.#original = mode === "original";
    this.#scale = this.#original ? 1 : this.#fitScale();
    this.#layout();
    return this.#original ? undefined : this.#scale;
  }

  focusAfterModeChange(): void {
    if (!this.#responsiveFit) return;
    withPassiveFocus(() => {
      this.#terminal.focus();
      if (!this.#viewport.contains(document.activeElement))
        this.#viewport.focus({ preventScroll: true });
    });
  }

  /** Record visible history text before reflow. Restores the text to its original viewport row once the new page arrives and uniquely matches. */
  rememberReflow(cols: number): (() => boolean) | undefined {
    return this.#reading.rememberReflow(cols);
  }

  commitGrid(): void {
    this.#layout();
  }

  historySynced(): void {
    if (
      this.#responsiveFit &&
      this.#following &&
      Math.abs(this.#targetTop - this.#followTop()) >= 1
    )
      this.#layout();
    else this.#reading.synced();
  }

  /**
   * Pane just transitioned from hidden to visible (in-place scene switch, SIGO-290): never laid out while hidden and browser reset scrollTop to 0;
   * lay out and position synchronously in the same task without waiting a frame so canvas measures the right origin immediately.
   */
  reveal(): void {
    if (this.#frame !== undefined) cancelAnimationFrame(this.#frame);
    this.#frame = undefined;
    this.#layout(true);
  }

  #fitScale(): number {
    return viewportFitScale(this.#viewport, this.#terminal, this.#padding());
  }

  latest(): void {
    this.#pulledTop = false;
    this.#pendingHistoryPosition = false;
    this.#pendingHistoryAnchor = undefined;
    this.#following = true;
    this.#terminal.scrollTo(0);
    this.#layout();
    // Returning focus from the unmounting Jump to latest button is passive: never steal control while observing.
    withPassiveFocus(() => this.#viewport.focus({ preventScroll: true }));
  }

  canScrollHistory(action: HistoryScrollAction): boolean {
    return this.#historyScrollTarget(action) !== undefined;
  }

  scrollHistory(action: HistoryScrollAction): false | void {
    const next = this.#historyScrollTarget(action);
    if (next === undefined) return false;
    // Mode/frame already updated history, so even if browser has not committed scroll position yet, use the newly computed reading anchor next frame.
    if (this.#frame !== undefined) {
      this.#targetTop = next;
      this.#following = atFollowScrollTop(this.#followTop(), next, this.#responsiveFit);
      this.#pendingHistoryPosition = true;
      this.#pendingHistoryAnchor = pendingScrollAnchor(
        next,
        this.#lineHeight(),
        this.#following,
        (row) => this.#historyRows.sequenceOfRow(row),
      );
      return;
    }
    const top = this.#viewport.scrollTop;
    this.#viewport.scrollTop = next;
    if (this.#viewport.scrollTop === top) return false;
    this.#updateFrame();
  }

  #historyScrollTarget(action: HistoryScrollAction): number | undefined {
    const terminal = this.#terminal;
    const viewport = this.#viewport;
    const bottom = this.#bottom();
    const top =
      this.#frame === undefined ? viewport.scrollTop : Math.min(this.#pendingTop(), bottom);
    return historyScrollTarget({
      action,
      historyScrollBlocked: terminal.historyScrollBlocked,
      scrollbackLength: terminal.getScroll().scrollbackLength,
      clientWidth: viewport.clientWidth,
      clientHeight: viewport.clientHeight,
      rows: terminal.rows,
      top,
      line: this.#lineHeight(),
      padding: this.#padding(),
      bottom,
      followTop: this.#followTop(),
    });
  }

  #pendingTop(): number {
    return pendingHistoryTop({
      anchor: this.#pendingHistoryAnchor,
      targetTop: this.#targetTop,
      rowOfSequence: (sequence) => this.#historyRows.rowOfSequence(sequence),
      line: this.#lineHeight(),
    });
  }

  dispose(): void {
    if (this.#frame !== undefined) cancelAnimationFrame(this.#frame);
    unregisterTerminalView(this.#viewport);
    this.#unsubscribe();
    this.#observer.disconnect();
    this.#viewport.removeEventListener("scroll", this.#onScroll);
    this.#viewport.removeEventListener("wheel", this.#onWheel);
    this.#viewport.removeEventListener("wheel", this.#onObservingWheel, true);
  }

  /**
   * Bottom scroll position computed from laid-out content height instead of reading scrollHeight: during splits or divider drags the Pane shrinks first
   * while the canvas host catches up slightly later in the stage pass; scrollHeight still reflects the old size and would misclassify bottom as reviewing.
   */
  #bottom(): number {
    return scrollBottom(this.#contentHeight, this.#viewport.clientHeight);
  }

  #followTop(): number {
    return followScrollTop({
      responsiveFit: this.#responsiveFit,
      original: this.#original,
      ownsGrid: this.#ownsGrid(),
      historyScrollBlocked: this.#historyScrollBlocked,
      cursor: this.#historyRows.getCursor?.(),
      bottom: this.#bottom(),
      history: this.#history,
      lineHeight: this.#lineHeight(),
      padding: this.#padding(),
      viewportHeight: this.#viewport.clientHeight,
    });
  }

  #lineHeight(): number {
    return this.#terminal.cellSize.height * this.#scale;
  }

  #padding(): number {
    return contentPadding(this.#content);
  }

  #layout(immediate = false): void {
    const viewport = this.#viewport;
    if (!viewport.clientWidth || !viewport.clientHeight) return;
    this.#laidSize = { width: viewport.clientWidth, height: viewport.clientHeight };
    const terminal = this.#terminal;
    const padding = this.#padding();
    const previousLine = this.#lastLineHeight || this.#lineHeight();
    if (this.#responsiveFit) this.#scale = this.#original ? 1 : this.#fitScale();
    // Preserved display:none Tabs may have scrollTop temporarily zeroed by the browser; use the last confirmed reading position.
    const previousTop = this.#targetTop;
    const previousHistory = this.#history;
    const { offset, scrollbackLength } = terminal.getScroll();
    const historyScrollBlocked = terminal.historyScrollBlocked;
    this.#history = scrollbackLength;
    if (this.#historyScrollBlocked !== historyScrollBlocked) {
      if (historyScrollBlocked) {
        this.#following = true;
        this.#pendingHistoryPosition = false;
        this.#pendingHistoryAnchor = undefined;
      }
      this.#historyScrollBlocked = historyScrollBlocked;
    }
    const line = this.#lineHeight();
    this.#lastLineHeight = line;
    const historyHeight = this.#history * line;
    const layout = applyScreenLayout({
      viewport,
      host: this.#host,
      content: this.#content,
      terminal,
      responsiveFit: this.#responsiveFit,
      original: this.#original,
      scale: this.#scale,
      padding,
      following: this.#following,
      ownsGrid: this.#ownsGrid(),
      historyHeight,
    });
    this.#canFit = layout.canFit;
    this.#contentHeight = layout.contentHeight;
    this.#targetTop = scrollTargetTop({
      following: this.#following,
      responsiveFit: this.#responsiveFit,
      followTop: this.#followTop(),
      offset,
      previousOffset: this.#offset,
      pendingHistoryPosition: this.#pendingHistoryPosition,
      previousHistory,
      history: this.#history,
      previousTop,
      previousLine,
      line,
      historyHeight,
      screenHeight: layout.screenHeight,
      viewportHeight: viewport.clientHeight,
    });
    // Commit virtual content height first and position on the next frame; never clamp new history target against stale scrollHeight.
    if (this.#frame !== undefined) return;
    scheduleScrollCommit({
      viewport,
      // Reflow can drop thousands of pixels of history at once; hand scroll range and follow position to the compositor in the same layout pass.
      immediate:
        immediate ||
        (this.#original && this.#following && this.#ownsGrid() && previousHistory > this.#history),
      targetTop: () => this.#targetTop,
      pendingTop: () => this.#pendingTop(),
      setFrame: (frame) => {
        this.#frame = frame;
      },
      relayout: () => this.#layout(true),
      updateFrame: () => this.#updateFrame(),
    });
  }

  #updateFrame(): void {
    const viewport = this.#viewport;
    if (!viewport.clientWidth || !viewport.clientHeight) return;
    // New screen history may arrive between a layout pass and its scroll commit; position against the current
    // scrollback instead of classifying following with stale history (which would leave the view stuck at the top).
    if (this.#terminal.getScroll().scrollbackLength !== this.#history) {
      this.#layout(true);
      return;
    }
    this.#pendingHistoryPosition = false;
    this.#pendingHistoryAnchor = undefined;
    this.#targetTop = viewport.scrollTop;
    const line = this.#lineHeight();
    const historyHeight = this.#history * line;
    const offset = historyOffsetAt({
      history: this.#history,
      historyHeight,
      scrollTop: viewport.scrollTop,
      line,
    });
    this.#offset = offset;
    this.#following = atFollowScrollTop(this.#followTop(), viewport.scrollTop, this.#responsiveFit);
    this.#reading.remember();
    this.#host.style.top = hostTopPosition({
      pinned: this.#following && this.#original && this.#ownsGrid(),
      responsiveFit: this.#responsiveFit,
      original: this.#original,
      viewportHeight: viewport.clientHeight,
      padding: this.#padding(),
      rows: this.#terminal.rows,
      line,
      historyHeight,
      offset,
      scrollTop: viewport.scrollTop,
    });
    this.#syncing = true;
    try {
      this.#terminal.scrollTo(offset);
    } finally {
      this.#syncing = false;
    }
    this.#publisher.publish({
      original: this.#original,
      canFit: this.#canFit,
      following: this.#following,
      historyScrollBlocked: this.#historyScrollBlocked,
      history: this.#history,
      scrollTop: viewport.scrollTop,
      pulledTop: this.#pulledTop,
      ...(this.#historyRows.isHistoryTrimmed && {
        isHistoryTrimmed: () => this.#historyRows.isHistoryTrimmed?.() ?? false,
      }),
    });
  }

  #onScroll = (): void => {
    if (this.#frame !== undefined) return;
    const viewport = this.#viewport;
    // Scroll events arrive a frame after the scrollTop write that caused them. If the pane resized in between (divider drag, split) and the
    // ResizeObserver has not laid out yet, the position was written for the old size: reading it against the new size would turn following
    // latest into reviewing and leave the view short of the bottom (SIGO-364). Lay out for the new size first, as `commit` does.
    if (
      this.#following &&
      (viewport.clientWidth !== this.#laidSize.width ||
        viewport.clientHeight !== this.#laidSize.height)
    ) {
      this.#layout(true);
      return;
    }
    this.#updateFrame();
  };

  #onObservingWheel = (event: WheelEvent): void => {
    observingWheel(event, {
      viewport: this.#viewport,
      ownsGrid: this.#ownsGrid(),
      lineHeight: this.#lineHeight(),
    });
  };

  #onWheel = (event: WheelEvent): void => {
    const result = viewportWheel(event, {
      viewport: this.#viewport,
      historyScrollBlocked: this.#historyScrollBlocked !== undefined,
      lineHeight: this.#lineHeight(),
    });
    if (result?.pulledTop === undefined || result.pulledTop === this.#pulledTop) return;
    this.#pulledTop = result.pulledTop;
    this.#updateFrame();
  };
}
