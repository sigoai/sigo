import type { TerminalView } from "@sigo/terminal-view";

// Geometry for `TerminalViewport`: one registered terminal per viewport element, fitting scale, and the
// content padding and line height that native scroll text is laid out with.

const terminalViews = new WeakMap<HTMLElement, TerminalView>();

export function registerTerminalView(viewport: HTMLElement, terminal: TerminalView): void {
  terminalViews.set(viewport, terminal);
}

export function unregisterTerminalView(viewport: HTMLElement): void {
  terminalViews.delete(viewport);
}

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

interface FitInput {
  readonly clientWidth: number;
  readonly clientHeight: number;
  readonly cols: number;
  readonly rows: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly padding: number;
}

/** Scale that shows the whole grid without enlarging it past original size. */
export function fitScale(input: FitInput): number {
  const padding = input.padding * 2;
  return Math.min(
    1,
    Math.max(1, input.clientWidth - padding) / (input.cols * input.cellWidth),
    Math.max(1, input.clientHeight - padding) / (input.rows * input.cellHeight),
  );
}

/** Fit scale derived directly from a mounted viewport element and terminal view. */
export function viewportFitScale(
  viewport: HTMLElement,
  terminal: TerminalView,
  padding: number,
): number {
  return fitScale({
    clientWidth: viewport.clientWidth,
    clientHeight: viewport.clientHeight,
    cols: terminal.cols,
    rows: terminal.rows,
    cellWidth: terminal.cellSize.width,
    cellHeight: terminal.cellSize.height,
    padding,
  });
}

export function contentPadding(content: HTMLElement): number {
  return Number.parseFloat(getComputedStyle(content).paddingLeft) || 0;
}

export function scrollBottom(contentHeight: number, viewportHeight: number): number {
  return Math.max(0, contentHeight - viewportHeight);
}

/** Left offset that centers a scaled grid while keeping content padding. */
export function centeredLeft(
  viewportWidth: number,
  padding: number,
  gridWidth: number,
  scale: number,
): number {
  return Math.max(0, (viewportWidth - padding * 2 - gridWidth * scale) / 2);
}

/** Vertical letterbox offset for a fitted responsive viewport. */
export function letterboxOffset(input: {
  readonly responsiveFit: boolean;
  readonly original: boolean;
  readonly viewportHeight: number;
  readonly padding: number;
  readonly rows: number;
  readonly line: number;
}): number {
  if (!input.responsiveFit || input.original) return 0;
  return Math.max(0, (input.viewportHeight - input.padding * 2 - input.rows * input.line) / 2);
}

/** CSS `top` value positioning the terminal host over the virtual scroll content. */
export function hostTopPosition(input: {
  readonly pinned: boolean;
  readonly responsiveFit: boolean;
  readonly original: boolean;
  readonly viewportHeight: number;
  readonly padding: number;
  readonly rows: number;
  readonly line: number;
  readonly historyHeight: number;
  readonly offset: number;
  readonly scrollTop: number;
}): string {
  if (input.pinned) return "0px";
  const letterbox = letterboxOffset(input);
  return `${input.historyHeight - input.offset * input.line - input.scrollTop + letterbox}px`;
}

interface ScreenLayoutInput {
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly cols: number;
  readonly rows: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly scale: number;
  readonly padding: number;
  readonly original: boolean;
  readonly following: boolean;
  readonly ownsGrid: boolean;
  readonly historyHeight: number;
}

export interface ScreenLayout {
  readonly canFit: boolean;
  readonly contentHeight: number;
  readonly contentWidth: number;
  readonly screenHeight: number;
}

/**
 * Scroll content size for one layout pass. When this client owns the grid (or takeover was sent), the
 * pending-reflow old screen is clipped from origin so extra pixels do not inflate native scroll distance
 * when following latest, and "fit screen" is not offered for a large pre-reflow grid.
 */
export function screenLayout(input: ScreenLayoutInput): ScreenLayout {
  const fit = fitScale({
    clientWidth: input.viewportWidth,
    clientHeight: input.viewportHeight,
    cols: input.cols,
    rows: input.rows,
    cellWidth: input.cellWidth,
    cellHeight: input.cellHeight,
    padding: input.padding,
  });
  const clipScreen = input.original && input.following && input.ownsGrid;
  const contentHeight =
    input.historyHeight +
    (clipScreen
      ? input.viewportHeight
      : Math.max(
          input.viewportHeight,
          input.rows * input.cellHeight * input.scale + input.padding * 2,
        ));
  const contentWidth = clipScreen
    ? input.viewportWidth
    : Math.max(input.viewportWidth, input.cols * input.cellWidth * input.scale + input.padding * 2);
  return {
    canFit: !clipScreen && fit < 1,
    contentHeight,
    contentWidth,
    screenHeight: input.historyHeight === 0 ? contentHeight : contentHeight - input.historyHeight,
  };
}

/** History offset (rows from the tail) for a scroll position, rounded to absorb fractional line heights. */
export function historyOffsetAt(input: {
  readonly history: number;
  readonly historyHeight: number;
  readonly scrollTop: number;
  readonly line: number;
}): number {
  return Math.max(
    0,
    // Scaled line height is often fractional while browser snaps scrollTop to integer pixels; round to absorb sub-half-line rounding error,
    // otherwise a 0.03-line gap at the bottom gets ceiled into reviewing one full row and loses track of new output.
    Math.min(input.history, Math.round((input.historyHeight - input.scrollTop) / input.line)),
  );
}

/** Apply layout dimensions and scale transforms to the viewport host and scroll content elements. */
export function applyScreenLayout(input: {
  readonly viewport: HTMLElement;
  readonly host: HTMLElement;
  readonly content: HTMLElement;
  readonly terminal: TerminalView;
  readonly responsiveFit: boolean;
  readonly original: boolean;
  readonly scale: number;
  readonly padding: number;
  readonly following: boolean;
  readonly ownsGrid: boolean;
  readonly historyHeight: number;
}): ScreenLayout {
  const width = input.terminal.cols * input.terminal.cellSize.width;
  if (input.responsiveFit) {
    input.host.style.left = input.original
      ? ""
      : `${centeredLeft(input.viewport.clientWidth, input.padding, width, input.scale)}px`;
  }
  const layout = screenLayout({
    viewportWidth: input.viewport.clientWidth,
    viewportHeight: input.viewport.clientHeight,
    cols: input.terminal.cols,
    rows: input.terminal.rows,
    cellWidth: input.terminal.cellSize.width,
    cellHeight: input.terminal.cellSize.height,
    scale: input.scale,
    padding: input.padding,
    original: input.original,
    following: input.following,
    ownsGrid: input.ownsGrid,
    historyHeight: input.historyHeight,
  });
  input.content.style.height = `${layout.contentHeight}px`;
  input.content.style.width = `${layout.contentWidth}px`;
  input.host.style.transform = `scale(${input.scale})`;
  return layout;
}

/**
 * Commit a laid-out scroll target once the browser has expanded `scrollHeight` to hold it,
 * re-laying out immediately if the viewport resized before the frame fired.
 */
export function scheduleScrollCommit(input: {
  readonly viewport: HTMLElement;
  readonly immediate: boolean;
  readonly targetTop: () => number;
  readonly pendingTop: () => number;
  readonly setFrame: (frame: number | undefined) => void;
  readonly relayout: () => void;
  readonly updateFrame: () => void;
}): void {
  const { viewport } = input;
  const { clientWidth: laidWidth, clientHeight: laidHeight } = viewport;
  const commit = () => {
    if (!viewport.clientWidth || !viewport.clientHeight) {
      input.setFrame(undefined);
      return;
    }
    // Pane resized again between layout and this frame (split or divider drag; rAF ran before ResizeObserver): target was computed for the old size,
    // so writing it directly would misclassify following-latest as reviewing. Re-layout for the new size and position immediately.
    if (viewport.clientWidth !== laidWidth || viewport.clientHeight !== laidHeight) {
      input.setFrame(undefined);
      input.relayout();
      return;
    }
    // Browser may not have committed new content layout yet; writing scrollTop now would clamp to 0 against old range and corrupt history offset.
    if (viewport.scrollHeight - viewport.clientHeight + 1 < input.targetTop()) {
      input.setFrame(requestAnimationFrame(commit));
      return;
    }
    input.setFrame(undefined);
    viewport.scrollTop = input.pendingTop();
    input.updateFrame();
  };
  if (input.immediate) commit();
  else input.setFrame(requestAnimationFrame(commit));
}
