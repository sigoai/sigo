/**
 * Narrow-window layout solver for `DeskShell` (Decision 0159).
 *
 * Enforces strict degradation order:
 * 1. `>= 1080px`: Sidebar docked inline (user-collapsible); right rail docked inline while
 *    `windowWidth - sidebarInlineWidth - railWidth >= 480`, otherwise degrades to overlay.
 * 2. `820px..1079px`: Sidebar docked inline (user-collapsible); right rail always degrades
 *    to a card over the panes.
 * 3. `< 820px` (down to `640px` min window width): Sidebar auto-collapses so the main stage
 *    retains full window width; manual toggle reveals sidebar as an overlay drawer; widening
 *    back to `>= 820px` auto-restores the sidebar if it was not explicitly collapsed by user.
 */

export const SIDEBAR_OPEN_WIDTH = 264;
/** Space around and between the cards of the work area (decision 0168). */
export const CARD_GAP = 8;
/** The Files card and the gap at its left. */
export const RIGHT_RAIL_WIDTH = 264 + CARD_GAP;
export const MIN_STAGE_WIDTH_FOR_PUSH = 480;
export const RIGHT_RAIL_INLINE_BREAKPOINT = 1080;
export const SIDEBAR_AUTO_COLLAPSE_BREAKPOINT = 820;

export type SidebarPresentation = "inline" | "overlay" | "collapsed";
export type RightRailPresentation = "inline" | "overlay" | "closed";

export interface NarrowWindowInput {
  readonly windowWidth: number;
  readonly sidebarUserCollapsed: boolean;
  readonly sidebarManualOverlayOpen: boolean;
  readonly rightRailOpen: boolean;
}

export interface NarrowWindowLayout {
  readonly sidebarMode: SidebarPresentation;
  readonly sidebarAutoCollapsed: boolean;
  readonly sidebarInlineWidth: number;
  readonly rightRailMode: RightRailPresentation;
  readonly rightRailInlineWidth: number;
  readonly stageWidth: number;
}

export function resolveNarrowWindowLayout(input: NarrowWindowInput): NarrowWindowLayout {
  const width = Math.max(0, Math.round(input.windowWidth));

  const sidebarAutoCollapsed = width < SIDEBAR_AUTO_COLLAPSE_BREAKPOINT;
  let sidebarMode: SidebarPresentation;
  if (sidebarAutoCollapsed) {
    sidebarMode = input.sidebarManualOverlayOpen ? "overlay" : "collapsed";
  } else {
    sidebarMode = input.sidebarUserCollapsed ? "collapsed" : "inline";
  }

  const sidebarInlineWidth = sidebarMode === "inline" ? SIDEBAR_OPEN_WIDTH : 0;

  let rightRailMode: RightRailPresentation;
  if (!input.rightRailOpen) {
    rightRailMode = "closed";
  } else if (width < RIGHT_RAIL_INLINE_BREAKPOINT) {
    rightRailMode = "overlay";
  } else if (width - sidebarInlineWidth - RIGHT_RAIL_WIDTH >= MIN_STAGE_WIDTH_FOR_PUSH) {
    rightRailMode = "inline";
  } else {
    rightRailMode = "overlay";
  }

  const rightRailInlineWidth = rightRailMode === "inline" ? RIGHT_RAIL_WIDTH : 0;
  const stageWidth = Math.max(0, width - sidebarInlineWidth - rightRailInlineWidth);

  return {
    sidebarMode,
    sidebarAutoCollapsed,
    sidebarInlineWidth,
    rightRailMode,
    rightRailInlineWidth,
    stageWidth,
  };
}

/** The area of the panes or the page, in window points: the cards and the gaps between them. */
export function resolveWorkArea(input: {
  readonly width: number;
  readonly height: number;
  readonly sidebarInline: boolean;
  readonly rightRailInlineWidth?: number;
}): { x: number; y: number; width: number; height: number } | undefined {
  const x = input.sidebarInline ? SIDEBAR_OPEN_WIDTH : CARD_GAP;
  const width = input.width - x - (input.rightRailInlineWidth ?? 0) - CARD_GAP;
  const height = input.height - CARD_GAP * 2;
  return width > 0 && height > 0 ? { x, y: CARD_GAP, width, height } : undefined;
}
