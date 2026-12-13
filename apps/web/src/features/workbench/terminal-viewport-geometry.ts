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
