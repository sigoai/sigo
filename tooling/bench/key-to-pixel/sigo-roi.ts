// Measurement ROI for the Sigo target (SIGO-346): the echo pane's screen in window coordinates (pt, relative to the
// window's top-left corner as capture.swift reads it through Accessibility), shrunk by an inset so pane borders and
// the neighbouring flood pane never enter the ROI.

export type WindowMetrics = {
  outerWidth: number;
  outerHeight: number;
  innerWidth: number;
  innerHeight: number;
};

export type Rect = { x: number; y: number; width: number; height: number };

/** Convert a viewport rect (CSS px, page zoom 1) into an integer ROI inside the window frame. */
export function paneRoi(window: WindowMetrics, viewportRect: Rect, inset = 4): Rect {
  // Chromium on macOS puts all browser chrome above the viewport; any horizontal frame is split evenly.
  const left = (window.outerWidth - window.innerWidth) / 2;
  const top = window.outerHeight - window.innerHeight;
  const x = Math.ceil(left + viewportRect.x + inset);
  const y = Math.ceil(top + viewportRect.y + inset);
  const right = Math.floor(left + viewportRect.x + viewportRect.width - inset);
  const bottom = Math.floor(top + viewportRect.y + viewportRect.height - inset);
  if (right - x < 40 || bottom - y < 40)
    throw new Error("Echo pane is too small for a measurement ROI.");
  if (right > window.outerWidth || bottom > window.outerHeight)
    throw new Error("Echo pane extends past the window frame.");
  return { x, y, width: right - x, height: bottom - y };
}

/** `--roi` argument for cli.ts run. */
export function formatRoi(roi: Rect): string {
  return `${roi.x},${roi.y},${roi.width},${roi.height}`;
}
