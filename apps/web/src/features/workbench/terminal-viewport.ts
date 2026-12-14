import type { TerminalHistoryScrollBlock, TerminalView } from "@sigo/terminal-view";
import { RECENT_SCROLLBACK_LINES } from "@sigo/terminal-vt/vt";

import { withPassiveFocus } from "./local-vt/local-vt-link.ts";

export type TerminalViewportMode = "fit" | "original";
export type HistoryScrollAction =
  | "scroll-page-up"
  | "scroll-page-down"
  | "scroll-top"
  | "scroll-bottom";
/** History row positioning from the local screen (`attachScreen`): map between row index and stable sequence, read scrollback text, and search cached history. */
interface HistoryRows {
  sequenceOfRow(row: number): number;
  rowOfSequence(sequence: number): number;
  scrollbackText(offset: number): string | undefined;
  findCachedHistoryRow(fragment: string): number | undefined;
  isHistoryTrimmed?(): boolean;
  getCursor?(): { y: number };
}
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

const terminalViews = new WeakMap<HTMLElement, TerminalView>();

/** Show at least two full terminal cells while keeping padding and native scrollbar gutter at original font size. */
export function minimumViewportSize(viewport: HTMLElement, vertical: boolean): number {
  const terminal = terminalViews.get(viewport);
  if (!terminal) return 0;
  const content = viewport.querySelector(".terminal-scroll-content");
  const padding = content ? Number.parseFloat(getComputedStyle(content).paddingLeft) : 0;
  const gutter = vertical
    ? viewport.offsetHeight - viewport.clientHeight
    : viewport.offsetWidth - viewport.clientWidth;
  return Math.ceil(
    padding * 2 + gutter + 2 * (vertical ? terminal.cellSize.height : terminal.cellSize.width),
  );
}

export interface TerminalViewportState {
  original: boolean;
  canFit: boolean;
  reviewing: boolean;
  historyScrollBlocked: TerminalHistoryScrollBlock | undefined;
  canScrollUp: boolean;
  canScrollDown: boolean;
  /**
   * Reached the very top of local history (SIGO-287): scrolled to top when history exists, or scrolled upward at top when none exists.
   * Local VT path shows the top-of-history boundary notice based on this (SIGO-301).
   */
  atHistoryTop: boolean;
  /**
   * Local history reached the retention cap (SIGO-301): engine trims oldest lines only past the cap; below the cap nothing was trimmed
   * and the top is the earliest line core gave at mount; at the cap, earlier output may already be trimmed.
   */
  historyTrimmed: boolean;
}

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
  readonly #responsiveFit: boolean;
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
  #reading: { text: string; index: number; top: number; cols: number } | undefined;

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
    terminalViews.set(viewport, terminal);
    this.#original = fittedScale === undefined;
    this.#scale = fittedScale ?? 1;
    this.#onChange = onChange;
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
    const reading = this.#reading;
    if (this.#following || cols === reading?.cols || reading?.cols !== this.#terminal.cols) return;
    const { text, index, top } = reading;
    const first = Math.floor(top);
    const fragment = Array.from(text).slice(0, Math.min(cols, 32)).join("");
    return () => {
      if (this.#following || Math.abs(this.#viewport.scrollTop / this.#lineHeight() - top) > 1)
        return true;
      const matched = this.#historyRows.findCachedHistoryRow(fragment);
      if (matched === undefined) return false;
      const row = Math.max(0, matched - index);
      this.#pendingHistoryPosition = true;
      this.#pendingHistoryAnchor = {
        sequence: this.#historyRows.sequenceOfRow(row),
        fraction: top - first,
      };
      this.#layout();
      return true;
    };
  }

  /** Record the first non-empty history line in the viewport (text, row offset in viewport, scroll position) while reviewing so reflow can restore it. */
  #rememberReading(): void {
    if (this.#following) {
      this.#reading = undefined;
      return;
    }
    const line = this.#lineHeight();
    const top = this.#viewport.scrollTop / line;
    const first = Math.floor(top);
    const count = Math.min(
      this.#terminal.rows,
      Math.ceil(this.#viewport.clientHeight / line),
      this.#history - first,
    );
    for (let index = 0; index < count; index++) {
      const text = this.#historyRows.scrollbackText(first + index)?.trim();
      if (!text) continue;
      this.#reading = { text, index, top, cols: this.#terminal.cols };
      return;
    }
    // History page for this screen has not arrived yet: keep the previous record (still valid at the same width).
    if (this.#reading && this.#reading.cols !== this.#terminal.cols) this.#reading = undefined;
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
    else if (!this.#following && this.#reading?.cols !== this.#terminal.cols)
      this.#rememberReading();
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
    const padding = this.#padding() * 2;
    return Math.min(
      1,
      Math.max(1, clientWidth - padding) / (cols * cellSize.width),
      Math.max(1, clientHeight - padding) / (rows * cellSize.height),
    );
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
      this.#following = this.#atFollowTop(next);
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
    if (terminal.historyScrollBlocked || terminal.getScroll().scrollbackLength === 0) return;
    const viewport = this.#viewport;
    if (!viewport.clientWidth || !viewport.clientHeight) return;
    const bottom = this.#bottom();
    const top =
      this.#frame === undefined ? viewport.scrollTop : Math.min(this.#pendingTop(), bottom);
    const line = this.#lineHeight();
    const visibleRows = Math.min(
      terminal.rows,
      Math.floor((viewport.clientHeight - this.#padding() * 2 + 0.01) / line),
    );
    const page = Math.max(1, visibleRows - 1) * line;
    const next = {
      "scroll-page-up": Math.max(0, top - page),
      "scroll-page-down": Math.min(bottom, top + page),
      "scroll-top": 0,
      "scroll-bottom": this.#followTop(),
    }[action];
    if (Math.abs(next - top) >= 1) return next;
  }

  #pendingTop(): number {
    const anchor = this.#pendingHistoryAnchor;
    if (!anchor) return this.#targetTop;
    const row = this.#historyRows.rowOfSequence(anchor.sequence);
    return row < 0 ? 0 : (row + anchor.fraction) * this.#lineHeight();
  }

  dispose(): void {
    if (this.#frame !== undefined) cancelAnimationFrame(this.#frame);
    terminalViews.delete(this.#viewport);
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
    return Math.max(0, this.#contentHeight - this.#viewport.clientHeight);
  }

  #followTop(): number {
    const cursor =
      this.#responsiveFit && this.#original && !this.#ownsGrid() && !this.#historyScrollBlocked
        ? this.#historyRows.getCursor?.()
        : undefined;
    if (!cursor) return this.#bottom();
    // The primary screen often has blank rows after the cursor at the core's headless size.
    return Math.max(
      0,
      Math.min(
        this.#bottom(),
        (this.#history + cursor.y + 1) * this.#lineHeight() +
          this.#padding() * 2 -
          this.#viewport.clientHeight,
      ),
    );
  }

  #atFollowTop(top: number): boolean {
    const distance = this.#followTop() - top;
    return (this.#responsiveFit ? Math.abs(distance) : distance) < 1;
  }

  #lineHeight(): number {
    return this.#terminal.cellSize.height * this.#scale;
  }

  #padding(): number {
    return Number.parseFloat(getComputedStyle(this.#content).paddingLeft) || 0;
  }

  #layout(immediate = false): void {
    const viewport = this.#viewport;
    if (!viewport.clientWidth || !viewport.clientHeight) return;
    this.#laidSize = { width: viewport.clientWidth, height: viewport.clientHeight };
    const terminal = this.#terminal;
    const padding = this.#padding();
    const width = terminal.cols * terminal.cellSize.width;
    const height = terminal.rows * terminal.cellSize.height;
    const previousLine = this.#lastLineHeight || this.#lineHeight();
    if (this.#responsiveFit) {
      this.#scale = this.#original ? 1 : this.#fitScale();
      this.#host.style.left = this.#original
        ? ""
        : `${Math.max(0, (viewport.clientWidth - padding * 2 - width * this.#scale) / 2)}px`;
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
    // When this client owns the grid (or takeover was sent), clip the pending-reflow old screen from origin so extra pixels do not inflate native scroll distance when following latest.
    // The grid will match the Pane size immediately, so do not offer "fit screen" (a large pre-reflow grid during takeover does not count as overflowing).
    const clipScreen = this.#original && this.#following && this.#ownsGrid();
    this.#canFit = !clipScreen && this.#fitScale() < 1;
    const screenHeight = clipScreen
      ? viewport.clientHeight
      : Math.max(viewport.clientHeight, height * this.#scale + padding * 2);
    this.#contentHeight = historyHeight + screenHeight;
    this.#content.style.height = `${this.#contentHeight}px`;
    const screenWidth = clipScreen
      ? viewport.clientWidth
      : Math.max(viewport.clientWidth, width * this.#scale + padding * 2);
    this.#content.style.width = `${screenWidth}px`;
    this.#host.style.transform = `scale(${this.#scale})`;

    if (this.#following && (this.#responsiveFit || offset === 0 || this.#pendingHistoryPosition)) {
      this.#targetTop = this.#followTop();
    } else if (
      this.#pendingHistoryPosition ||
      (previousHistory !== this.#history && !this.#following)
    ) {
      // Engine already preserves the reading anchor on new output; keep the same position even when only part of the screen is visible without chasing cursor.
      this.#targetTop = (previousTop / previousLine) * line;
    } else if (offset !== this.#offset || previousLine !== line) {
      this.#targetTop =
        offset === 0
          ? historyHeight + screenHeight - viewport.clientHeight
          : historyHeight - offset * line;
    } else {
      this.#targetTop = previousTop;
    }
    this.#targetTop = Math.max(
      0,
      Math.min(historyHeight + screenHeight - viewport.clientHeight, this.#targetTop),
    );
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
    if (immediate || (clipScreen && previousHistory > this.#history)) {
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
    const offset = Math.max(
      0,
      // Scaled line height is often fractional while browser snaps scrollTop to integer pixels; round to absorb sub-half-line rounding error,
      // otherwise a 0.03-line gap at the bottom gets ceiled into reviewing one full row and loses track of new output.
      Math.min(this.#history, Math.round((historyHeight - viewport.scrollTop) / line)),
    );
    this.#offset = offset;
    this.#following = this.#atFollowTop(viewport.scrollTop);
    this.#rememberReading();
    const pinned = this.#following && this.#original && this.#ownsGrid();
    const letterbox =
      this.#responsiveFit && !this.#original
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
    const state = {
      original: this.#original,
      canFit: this.#canFit,
      reviewing: !this.#following,
      historyScrollBlocked: this.#historyScrollBlocked,
      canScrollUp: !this.#historyScrollBlocked && this.#history > 0 && viewport.scrollTop >= 1,
      canScrollDown: !this.#historyScrollBlocked && this.#history > 0 && !this.#following,
      atHistoryTop:
        !this.#historyScrollBlocked &&
        viewport.scrollTop < 1 &&
        (this.#pulledTop || (this.#history > 0 && !this.#following)),
      historyTrimmed:
        (this.#historyRows.isHistoryTrimmed?.() ?? false) ||
        this.#history >= RECENT_SCROLLBACK_LINES,
    };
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

  #onObservingWheel = (event: WheelEvent): void => {
    if (this.#ownsGrid() || event.ctrlKey) return;
    // Leave passive gestures to the native viewport, even when a TUI requested mouse reporting.
    event.stopPropagation();
    if (event.shiftKey && this.#viewport.scrollWidth > this.#viewport.clientWidth) {
      event.preventDefault();
      this.#viewport.scrollLeft += (event.deltaX || event.deltaY) * this.#wheelFactor(event);
    }
  };

  #wheelFactor(event: WheelEvent): number {
    if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) return this.#lineHeight();
    if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) return this.#viewport.clientHeight;
    return 1;
  }

  #onWheel = (event: WheelEvent): void => {
    // Never move the local viewport for wheel events already handled by the program. Shift always stays with local panning without switching roles at boundaries.
    if (event.defaultPrevented || event.ctrlKey) return;
    const viewport = this.#viewport;
    if (!event.shiftKey && !this.#historyScrollBlocked) {
      const pulled =
        event.deltaY < 0 && viewport.scrollTop < 1 ? true : event.deltaY > 0 ? false : undefined;
      if (pulled !== undefined && pulled !== this.#pulledTop) {
        this.#pulledTop = pulled;
        this.#updateFrame();
      }
    }
    const factor = this.#wheelFactor(event);
    if (event.shiftKey) {
      event.preventDefault();
      if (this.#historyScrollBlocked && viewport.scrollHeight > viewport.clientHeight)
        viewport.scrollTop += event.deltaY * factor;
      else viewport.scrollLeft += (event.deltaX || event.deltaY) * factor;
    } else if (this.#historyScrollBlocked && Math.abs(event.deltaY) >= Math.abs(event.deltaX)) {
      event.preventDefault();
    }
  };
}
