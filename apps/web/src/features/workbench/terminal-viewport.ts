import type { TerminalHistoryScrollBlock, TerminalView } from "@sigo/terminal-view";
import { RECENT_SCROLLBACK_LINES } from "@sigo/terminal-vt/vt";

import { withPassiveFocus } from "./local-vt/local-vt-link.ts";
import {
  centeredLeft,
  contentPadding,
  historyOffsetAt,
  screenLayout,
  fitScale,
  registerTerminalView,
  scrollBottom,
  unregisterTerminalView,
} from "./terminal-viewport-geometry.ts";
import {
  historyScrollTarget,
  pendingHistoryTop,
  scrollTargetTop,
  type HistoryRows,
  type HistoryScrollAction,
} from "./terminal-viewport-history.ts";
import { ReadingTracker } from "./terminal-viewport-reading.ts";
import { viewportState, type TerminalViewportState } from "./terminal-viewport-state.ts";
import { viewportWheel } from "./terminal-viewport-wheel.ts";

export type TerminalViewportMode = "fit" | "original";
export type { HistoryScrollAction } from "./terminal-viewport-history.ts";
export type { TerminalViewportState } from "./terminal-viewport-state.ts";
export { minimumViewportSize } from "./terminal-viewport-geometry.ts";
export type AttachTerminalViewport = (
  view: TerminalView,
  historyRows: HistoryRows,
  ownsGrid: () => boolean,
) =>
  | {
      /**
       * Call before cols change (reflow): record the history text currently being read; the returned callback restores it to its viewport row
       * after the new-width history page arrives. Returning true means restored or no longer needed (returned to latest or scrolled away); false means retry next frame.
       */
      rememberReflow(cols: number): (() => boolean) | undefined;
      commitGrid(original: boolean): void;
      screenScale(): number;
      /** Local screen caught up by one frame (including history page arrival): record reading position if still unrecorded while reviewing. */
      historySynced(): void;
      /** Pane just changed from hidden to visible: lay out and position synchronously so the canvas renders at the right origin in the same task. */
      reveal(): void;
      dispose(): void;
    }
  | undefined;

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
  readonly #onChange: (state: TerminalViewportState) => void;
  readonly #observer: ResizeObserver;
  readonly #unsubscribe: () => void;
  #original: boolean;
  readonly #autoFit: boolean;
  #canFit = false;
  #scale = 1;
  #lastLineHeight = 0;
  #history = 0;
  #offset = 0;
  #following = true;
  #historyScrollBlocked: TerminalHistoryScrollBlock | undefined;
  #syncing = false;
  #state = "";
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
    autoFit = false,
  ) {
    this.#ownsGrid = ownsGrid;
    this.#autoFit = autoFit;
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
    this.#onChange = onChange;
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

  /** Record visible history text before reflow. Restores the text to its original viewport row once the new page arrives and uniquely matches. */
  rememberReflow(cols: number): (() => boolean) | undefined {
    return this.#reading.rememberReflow(cols);
  }

  commitGrid(): void {
    this.#layout();
  }

  historySynced(): void {
    this.#reading.synced();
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
    const { clientWidth, clientHeight } = this.#viewport;
    const { cols, rows, cellSize } = this.#terminal;
    return fitScale({
      clientWidth,
      clientHeight,
      cols,
      rows,
      cellWidth: cellSize.width,
      cellHeight: cellSize.height,
      padding: this.#padding(),
    });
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
      this.#following = this.#bottom() - next < 1;
      this.#pendingHistoryPosition = true;
      const position = next / this.#lineHeight();
      const row = Math.floor(position);
      this.#pendingHistoryAnchor = this.#following
        ? undefined
        : { sequence: this.#historyRows.sequenceOfRow(row), fraction: position - row };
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
  }

  /**
   * Bottom scroll position computed from laid-out content height instead of reading scrollHeight: during splits or divider drags the Pane shrinks first
   * while the canvas host catches up slightly later in the stage pass; scrollHeight still reflects the old size and would misclassify bottom as reviewing.
   */
  #bottom(): number {
    return scrollBottom(this.#contentHeight, this.#viewport.clientHeight);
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
    const width = terminal.cols * terminal.cellSize.width;
    const previousLine = this.#lastLineHeight || this.#lineHeight();
    if (this.#autoFit) {
      this.#original = this.#ownsGrid();
      this.#scale = this.#original ? 1 : this.#fitScale();
      this.#host.style.left = this.#original
        ? ""
        : `${centeredLeft(viewport.clientWidth, padding, width, this.#scale)}px`;
    }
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
    const layout = screenLayout({
      viewportWidth: viewport.clientWidth,
      viewportHeight: viewport.clientHeight,
      cols: terminal.cols,
      rows: terminal.rows,
      cellWidth: terminal.cellSize.width,
      cellHeight: terminal.cellSize.height,
      scale: this.#scale,
      padding,
      original: this.#original,
      following: this.#following,
      ownsGrid: this.#ownsGrid(),
      historyHeight,
    });
    const { screenHeight } = layout;
    this.#canFit = layout.canFit;
    this.#contentHeight = layout.contentHeight;
    this.#content.style.height = `${this.#contentHeight}px`;
    this.#content.style.width = `${layout.contentWidth}px`;
    this.#host.style.transform = `scale(${this.#scale})`;

    this.#targetTop = scrollTargetTop({
      following: this.#following,
      offset,
      previousOffset: this.#offset,
      pendingHistoryPosition: this.#pendingHistoryPosition,
      previousHistory,
      history: this.#history,
      previousTop,
      previousLine,
      line,
      historyHeight,
      screenHeight,
      viewportHeight: viewport.clientHeight,
    });
    // Commit virtual content height first and position on the next frame; never clamp new history target against stale scrollHeight.
    if (this.#frame !== undefined) return;
    const { clientWidth: laidWidth, clientHeight: laidHeight } = viewport;
    const commit = () => {
      if (!viewport.clientWidth || !viewport.clientHeight) {
        this.#frame = undefined;
        return;
      }
      // Pane resized again between layout and this frame (split or divider drag; rAF ran before ResizeObserver): target was computed for the old size,
      // so writing it directly would misclassify following-latest as reviewing. Re-layout for the new size and position immediately.
      if (viewport.clientWidth !== laidWidth || viewport.clientHeight !== laidHeight) {
        this.#frame = undefined;
        this.#layout(true);
        return;
      }
      // Browser may not have committed new content layout yet; writing scrollTop now would clamp to 0 against old range and corrupt history offset.
      if (viewport.scrollHeight - viewport.clientHeight + 1 < this.#targetTop) {
        this.#frame = requestAnimationFrame(commit);
        return;
      }
      this.#frame = undefined;
      viewport.scrollTop = this.#pendingTop();
      this.#updateFrame();
    };
    if (
      immediate ||
      (this.#original && this.#following && this.#ownsGrid() && previousHistory > this.#history)
    ) {
      // Reflow can drop thousands of pixels of history at once; hand scroll range and follow position to the compositor in the same layout pass.
      commit();
    } else this.#frame = requestAnimationFrame(commit);
  }

  #updateFrame(): void {
    const viewport = this.#viewport;
    if (!viewport.clientWidth || !viewport.clientHeight) return;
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
    this.#following = this.#bottom() - viewport.scrollTop < 1;
    this.#reading.remember();
    const pinned = this.#following && this.#original && this.#ownsGrid();
    const letterbox =
      this.#autoFit && !this.#original
        ? Math.max(
            0,
            (viewport.clientHeight - this.#padding() * 2 - this.#terminal.rows * line) / 2,
          )
        : 0;
    this.#host.style.top = pinned
      ? "0px"
      : `${historyHeight - offset * line - viewport.scrollTop + letterbox}px`;
    this.#syncing = true;
    try {
      this.#terminal.scrollTo(offset);
    } finally {
      this.#syncing = false;
    }
    const state = viewportState({
      original: this.#original,
      canFit: this.#canFit,
      following: this.#following,
      historyScrollBlocked: this.#historyScrollBlocked,
      history: this.#history,
      scrollTop: viewport.scrollTop,
      pulledTop: this.#pulledTop,
      historyTrimmed:
        (this.#historyRows.isHistoryTrimmed?.() ?? false) ||
        this.#history >= RECENT_SCROLLBACK_LINES,
    });
    const key = JSON.stringify(state);
    if (key === this.#state) return;
    this.#state = key;
    this.#onChange(state);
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
