// Breakpoint for iPad split layout (IPadSplit): switches by window width rather than device type
// (since iPadOS 26 allows arbitrary window resizing and Apple does not publish min window widths or size class thresholds).
// Breakpoint = min sidebar width + width needed for minimum terminal columns;
// narrower than breakpoint falls back to phone Inbox / Spaces bottom tabs. Numbers from SIGO-95 comments (measured on iPad simulator).

/** Minimum sidebar width: Inbox rows must fit square badge, title, status dot, and duration (IPadSplit board is 340 sidebar at 1180 width). */
export const SIDEBAR_MIN_WIDTH = 320;
/** Maximum sidebar width: wider only costs the terminal columns. */
export const SIDEBAR_MAX_WIDTH = 360;
/** Minimum columns the right-pane terminal must fit: 80 columns is the default minimum width assumed by terminal apps. */
export const MIN_TERMINAL_COLUMNS = 80;
/**
 * Terminal cell width (points): cellWidth reported by onResize for expo-libghostty's default 14pt monospace font on iPad simulator.
 * Changes with font size; the breakpoint uses the default font size.
 */
export const TERMINAL_CELL_WIDTH = 8;

/** Minimum window width required for split layout: min sidebar width + 80 terminal columns. */
export const SPLIT_MIN_WIDTH = SIDEBAR_MIN_WIDTH + MIN_TERMINAL_COLUMNS * TERMINAL_CELL_WIDTH;

export type SplitLayout = { split: false } | { split: true; sidebarWidth: number };

/** Choose layout by window width: use split layout when wide enough, with sidebar ~29% (board 340 / 1180) clamped between min and max width. */
export function splitLayout(windowWidth: number): SplitLayout {
  if (windowWidth < SPLIT_MIN_WIDTH) return { split: false };
  const sidebarWidth = Math.min(
    SIDEBAR_MAX_WIDTH,
    Math.max(SIDEBAR_MIN_WIDTH, Math.round(windowWidth * (340 / 1180))),
  );
  return { split: true, sidebarWidth };
}
