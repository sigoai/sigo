import type { TerminalHistoryScrollBlock } from "@sigo/terminal-view";

// Published viewport state for `TerminalViewport` (ADR-0028 local screen): derived once per frame so
// scroll/home controls observe the same reviewing and history-boundary projection.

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

interface ViewportStateInput {
  readonly original: boolean;
  readonly canFit: boolean;
  readonly following: boolean;
  readonly historyScrollBlocked: TerminalHistoryScrollBlock | undefined;
  readonly history: number;
  readonly scrollTop: number;
  /** Scrolled upward at the top (counts as at-top even with no scrollable history). */
  readonly pulledTop: boolean;
  readonly historyTrimmed: boolean;
}

export function viewportState(input: ViewportStateInput): TerminalViewportState {
  return {
    original: input.original,
    canFit: input.canFit,
    reviewing: !input.following,
    historyScrollBlocked: input.historyScrollBlocked,
    canScrollUp: !input.historyScrollBlocked && input.history > 0 && input.scrollTop >= 1,
    canScrollDown: !input.historyScrollBlocked && input.history > 0 && !input.following,
    atHistoryTop:
      !input.historyScrollBlocked &&
      input.scrollTop < 1 &&
      (input.pulledTop || (input.history > 0 && !input.following)),
    historyTrimmed: input.historyTrimmed,
  };
}
