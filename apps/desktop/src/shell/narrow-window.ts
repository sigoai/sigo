/**
 * Narrow-window layout solver for `DeskShell` (Decision 0159).
 *
 * Enforces strict degradation order:
 * 1. `>= 1080px`: Sidebar docked inline (user-collapsible); right rail docked inline while
 *    `windowWidth - sidebarInlineWidth - railWidth >= 480`, otherwise degrades to overlay.
 * 2. `820px..1079px`: Sidebar docked inline (user-collapsible); right rail always degrades
 *    to a right-anchored overlay drawer (`min(railWidth, max(240, windowWidth - 48))`).
 * 3. `< 820px` (down to `640px` min window width): Sidebar auto-collapses so the main stage
 *    retains full window width; manual toggle reveals sidebar as an overlay drawer; widening
 *    back to `>= 820px` auto-restores the sidebar if it was not explicitly collapsed by user.
 */

export const SIDEBAR_OPEN_WIDTH = 264;
export const DEFAULT_RIGHT_RAIL_WIDTH = 340;
export const MIN_RIGHT_RAIL_WIDTH = 280;
export const MAX_RIGHT_RAIL_WIDTH = 480;
export const MIN_STAGE_WIDTH_FOR_PUSH = 480;
export const RIGHT_RAIL_INLINE_BREAKPOINT = 1080;
export const SIDEBAR_AUTO_COLLAPSE_BREAKPOINT = 820;
export const OVERLAY_RAIL_MIN_WIDTH = 240;
export const OVERLAY_RAIL_VIEWPORT_MARGIN = 48;

export type SidebarPresentation = "inline" | "overlay" | "collapsed";
export type RightRailPresentation = "inline" | "overlay" | "closed";

export interface NarrowWindowInput {
  readonly windowWidth: number;
  readonly sidebarUserCollapsed: boolean;
  readonly sidebarManualOverlayOpen: boolean;
  readonly rightRailOpen: boolean;
  readonly rightRailWidth?: number;
}

export interface NarrowWindowLayout {
  readonly sidebarMode: SidebarPresentation;
  readonly sidebarAutoCollapsed: boolean;
  readonly sidebarInlineWidth: number;
  readonly rightRailMode: RightRailPresentation;
  readonly rightRailInlineWidth: number;
  readonly rightRailOverlayWidth: number;
  readonly stageWidth: number;
}

export function clampRightRailWidth(width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_RIGHT_RAIL_WIDTH;
  return Math.max(MIN_RIGHT_RAIL_WIDTH, Math.min(MAX_RIGHT_RAIL_WIDTH, Math.round(width)));
}

export function resolveNarrowWindowLayout(input: NarrowWindowInput): NarrowWindowLayout {
  const width = Math.max(0, Math.round(input.windowWidth));
  const railWidth = clampRightRailWidth(input.rightRailWidth ?? DEFAULT_RIGHT_RAIL_WIDTH);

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
  } else if (width - sidebarInlineWidth - railWidth >= MIN_STAGE_WIDTH_FOR_PUSH) {
    rightRailMode = "inline";
  } else {
    rightRailMode = "overlay";
  }

  const rightRailInlineWidth = rightRailMode === "inline" ? railWidth : 0;
  const rightRailOverlayWidth = Math.min(
    railWidth,
    Math.max(OVERLAY_RAIL_MIN_WIDTH, width - OVERLAY_RAIL_VIEWPORT_MARGIN),
  );
  const stageWidth = Math.max(0, width - sidebarInlineWidth - rightRailInlineWidth);

  return {
    sidebarMode,
    sidebarAutoCollapsed,
    sidebarInlineWidth,
    rightRailMode,
    rightRailInlineWidth,
    rightRailOverlayWidth,
    stageWidth,
  };
}
