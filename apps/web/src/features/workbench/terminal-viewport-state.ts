import type { TerminalHistoryScrollBlock, TerminalView } from "@sigo/terminal-view";
import { RECENT_SCROLLBACK_LINES } from "@sigo/terminal-vt/vt";

import type { HistoryRows } from "./terminal-viewport-history.ts";

export type TerminalViewportMode = "fit" | "original";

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

/** Deduplicated viewport state emitter so identical frame updates do not trigger React re-renders. */
export class ViewportStatePublisher {
  readonly #onChange: (state: TerminalViewportState) => void;
  #lastKey = "";

  constructor(onChange: (state: TerminalViewportState) => void) {
    this.#onChange = onChange;
  }

  publish(
    input: Omit<ViewportStateInput, "historyTrimmed"> & {
      readonly isHistoryTrimmed?: () => boolean;
    },
  ): void {
    const state = viewportState({
      ...input,
      historyTrimmed:
        (input.isHistoryTrimmed?.() ?? false) || input.history >= RECENT_SCROLLBACK_LINES,
    });
    const key = JSON.stringify(state);
    if (key === this.#lastKey) return;
    this.#lastKey = key;
    this.#onChange(state);
  }
}
