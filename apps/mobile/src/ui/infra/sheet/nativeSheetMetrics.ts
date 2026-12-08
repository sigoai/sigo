// Single source of metrics for native sheets.
import { iosMetrics } from "../../../platform/theme/shape.generated.ts";

/** Visual bottom spacing for body (pt): native insetAdjustment already includes the bottom safe area in sheet height, so this only adds breathing room. */
export const SHEET_CONTENT_BOTTOM_PX = 8;

/**
 * Sheet header height (pt): top 12 + bar button 44 + bottom 8. The header floats in the native header slot
 * (absolute, content scrolls underneath); body reserves matching spacer height and a scroll view immediately following extends underneath.
 */
export const SHEET_HEADER_HEIGHT_PX = 12 + iosMetrics["bar-button"] + 8;

/** Max list height inside a content-detent sheet (fraction of window height). */
export function sheetBodyListMaxHeight(windowHeight: number): number {
  return Math.round(windowHeight * 0.7);
}

/** Upper bound (pt) for system gap between a native large-detent top edge and the status bar safe area. */
const NATIVE_SHEET_COVER_SLACK_PX = 24;

/** Whether the sheet covers the underlying screen at its actual position (position = screen-coordinate top edge from TrueSheet onPositionChange). */
export function nativeSheetCoversScreen(position: number, topInset: number): boolean {
  return position <= topInset + NATIVE_SHEET_COVER_SLACK_PX;
}
