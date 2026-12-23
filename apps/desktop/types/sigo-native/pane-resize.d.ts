/** One divider the arrow keys move in Resize mode. The percents are whole and add up to 100. */
export interface PaneResizeDividerVm {
  readonly splitId: string;
  readonly dividerIndex: number;
  readonly firstPercent: number;
  readonly secondPercent: number;
  /** It moved last. */
  readonly active: boolean;
  readonly firstSmallest: boolean;
  readonly secondSmallest: boolean;
}

/** Keyboard Resize mode (decision 0179). */
export interface PaneResizeVm {
  /** The pane being resized; empty outside the mode. */
  readonly paneId: string;
  readonly dividers: readonly PaneResizeDividerVm[];
  /** Goes up each time a layout change from elsewhere ended the mode without saving. */
  readonly stoppedId: number;
  readonly stoppedPaneId: string;
}
