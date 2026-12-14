import type { TerminalHistoryScrollBlock } from "@sigo/terminal-view";

// History reading-position bookkeeping for `TerminalViewport`: the row/sequence mapping stays with the
// viewport, while these pure helpers answer where a scroll Command lands and which history line is being read.

export type HistoryScrollAction =
  | "scroll-page-up"
  | "scroll-page-down"
  | "scroll-top"
  | "scroll-bottom";

/** History row positioning from the local screen (`attachScreen`): map between row index and stable sequence, read scrollback text, and search cached history. */
export interface HistoryRows {
  sequenceOfRow(row: number): number;
  rowOfSequence(sequence: number): number;
  scrollbackText(offset: number): string | undefined;
  findCachedHistoryRow(fragment: string): number | undefined;
  isHistoryTrimmed?(): boolean;
  getCursor?(): { y: number };
}

/** First non-empty history line read at a scroll position, used to restore it across reflow. */
export interface HistoryReading {
  readonly text: string;
  readonly index: number;
  readonly top: number;
  readonly cols: number;
}

interface ScrollTargetInput {
  readonly action: HistoryScrollAction;
  readonly historyScrollBlocked: TerminalHistoryScrollBlock | undefined;
  readonly scrollbackLength: number;
  readonly clientWidth: number;
  readonly clientHeight: number;
  readonly rows: number;
  /** Current scroll top, or the pending target while a frame is in flight. */
  readonly top: number;
  readonly line: number;
  readonly padding: number;
  readonly bottom: number;
  readonly followTop: number;
}

/** Next scroll position for a history Command; `undefined` when the Command cannot move the view. */
export function historyScrollTarget(input: ScrollTargetInput): number | undefined {
  if (input.historyScrollBlocked || input.scrollbackLength === 0) return;
  if (!input.clientWidth || !input.clientHeight) return;
  const { bottom, line, top } = input;
  const visibleRows = Math.min(
    input.rows,
    Math.floor((input.clientHeight - input.padding * 2 + 0.01) / line),
  );
  const page = Math.max(1, visibleRows - 1) * line;
  const next = {
    "scroll-page-up": Math.max(0, top - page),
    "scroll-page-down": Math.min(bottom, top + page),
    "scroll-top": 0,
    "scroll-bottom": input.followTop,
  }[input.action];
  if (Math.abs(next - top) >= 1) return next;
}

interface ReadingInput {
  readonly scrollTop: number;
  readonly line: number;
  readonly rows: number;
  readonly clientHeight: number;
  readonly history: number;
  readonly cols: number;
  readonly scrollbackText: (offset: number) => string | undefined;
}

/** Record the first non-empty history line in the viewport (text, row offset in viewport, scroll position). */
export function findReading(input: ReadingInput): HistoryReading | undefined {
  const top = input.scrollTop / input.line;
  const first = Math.floor(top);
  const count = Math.min(
    input.rows,
    Math.ceil(input.clientHeight / input.line),
    input.history - first,
  );
  for (let index = 0; index < count; index++) {
    const text = input.scrollbackText(first + index)?.trim();
    if (!text) continue;
    return { text, index, top, cols: input.cols };
  }
}

interface ReflowInput {
  readonly following: boolean;
  readonly cols: number;
  readonly reading: HistoryReading | undefined;
  readonly terminalCols: number;
}

/** Anchor for restoring the reading line after reflow; `undefined` when the view no longer needs it. */
export function reflowReading(input: ReflowInput): HistoryReading | undefined {
  const reading = input.reading;
  if (input.following || input.cols === reading?.cols || reading?.cols !== input.terminalCols)
    return;
  return reading;
}

/** Reading line fragment matched against the new-width history page (at most 32 cells). */
export function reflowFragment(reading: HistoryReading, cols: number): string {
  return Array.from(reading.text).slice(0, Math.min(cols, 32)).join("");
}

interface PendingTopInput {
  readonly anchor: { sequence: number; fraction: number } | undefined;
  readonly targetTop: number;
  readonly rowOfSequence: (sequence: number) => number;
  readonly line: number;
}

/** Viewport top to write once the pending history page arrives. */
export function pendingHistoryTop(input: PendingTopInput): number {
  const anchor = input.anchor;
  if (!anchor) return input.targetTop;
  const row = input.rowOfSequence(anchor.sequence);
  return row < 0 ? 0 : (row + anchor.fraction) * input.line;
}

interface TargetTopInput {
  readonly following: boolean;
  readonly responsiveFit: boolean;
  readonly followTop: number;
  readonly offset: number;
  readonly previousOffset: number;
  readonly pendingHistoryPosition: boolean;
  readonly previousHistory: number;
  readonly history: number;
  readonly previousTop: number;
  readonly previousLine: number;
  readonly line: number;
  readonly historyHeight: number;
  readonly screenHeight: number;
  readonly viewportHeight: number;
}

/** Scroll target for the next layout pass, clamped to the laid-out content. */
export function scrollTargetTop(input: TargetTopInput): number {
  let target: number;
  if (
    input.following &&
    (input.responsiveFit || input.offset === 0 || input.pendingHistoryPosition)
  ) {
    target = input.followTop;
  } else if (
    input.pendingHistoryPosition ||
    (input.previousHistory !== input.history && !input.following)
  ) {
    // Engine already preserves the reading anchor on new output; keep the same position even when only part of the screen is visible without chasing cursor.
    target = (input.previousTop / input.previousLine) * input.line;
  } else if (input.offset !== input.previousOffset || input.previousLine !== input.line) {
    target =
      input.offset === 0
        ? input.historyHeight + input.screenHeight - input.viewportHeight
        : input.historyHeight - input.offset * input.line;
  } else {
    target = input.previousTop;
  }
  return Math.max(
    0,
    Math.min(input.historyHeight + input.screenHeight - input.viewportHeight, target),
  );
}

/** Target scrollTop when following live output; responsive passive views track the live cursor row. */
export function followScrollTop(input: {
  readonly responsiveFit: boolean;
  readonly original: boolean;
  readonly ownsGrid: boolean;
  readonly historyScrollBlocked: TerminalHistoryScrollBlock | undefined;
  readonly cursor: { y: number } | undefined;
  readonly bottom: number;
  readonly history: number;
  readonly lineHeight: number;
  readonly padding: number;
  readonly viewportHeight: number;
}): number {
  const cursor =
    input.responsiveFit && input.original && !input.ownsGrid && !input.historyScrollBlocked
      ? input.cursor
      : undefined;
  if (!cursor) return input.bottom;
  // The primary screen often has blank rows after the cursor at the core's headless size.
  return Math.max(
    0,
    Math.min(
      input.bottom,
      (input.history + cursor.y + 1) * input.lineHeight + input.padding * 2 - input.viewportHeight,
    ),
  );
}

export function atFollowScrollTop(followTop: number, top: number, responsiveFit: boolean): boolean {
  const distance = followTop - top;
  return (responsiveFit ? Math.abs(distance) : distance) < 1;
}

export function pendingScrollAnchor(
  next: number,
  lineHeight: number,
  following: boolean,
  sequenceOfRow: (row: number) => number,
): { sequence: number; fraction: number } | undefined {
  if (following) return undefined;
  const position = next / lineHeight;
  const row = Math.floor(position);
  return { sequence: sequenceOfRow(row), fraction: position - row };
}
