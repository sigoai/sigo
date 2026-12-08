// Scrollbar geometry: matches what ghostty-web CanvasRenderer.renderScrollbar draws
// (4px from right edge, 8px wide, 4px top/bottom padding, 20px minimum thumb); hit-testing and dragging share these dimensions.

const BAR_WIDTH = 8;
const RIGHT_MARGIN = 4;
const PADDING = 4;
const MIN_THUMB = 20;
/** Hit region is slightly wider on both sides than the drawn vertical bar for easier grabbing. */
const HIT_SLOP = 3;

export interface ScrollbarGeometry {
  /** Left edge of the drawn vertical bar. */
  readonly barLeft: number;
  readonly hitLeft: number;
  readonly trackTop: number;
  readonly trackHeight: number;
  readonly thumbTop: number;
  readonly thumbHeight: number;
  readonly scrollback: number;
}

/** Dimensions are CSS pixels within the canvas. */
export function scrollbarGeometry(
  width: number,
  height: number,
  rows: number,
  scrollback: number,
  offset: number,
): ScrollbarGeometry {
  const trackHeight = height - PADDING * 2;
  const thumbHeight = Math.max(MIN_THUMB, (rows / (scrollback + rows)) * trackHeight);
  const ratio = scrollback === 0 ? 0 : offset / scrollback;
  return {
    barLeft: width - BAR_WIDTH - RIGHT_MARGIN,
    hitLeft: width - BAR_WIDTH - RIGHT_MARGIN - HIT_SLOP,
    trackTop: PADDING,
    trackHeight,
    thumbTop: PADDING + (trackHeight - thumbHeight) * (1 - ratio),
    thumbHeight,
    scrollback,
  };
}

export function onThumb(geometry: ScrollbarGeometry, y: number): boolean {
  return y >= geometry.thumbTop && y <= geometry.thumbTop + geometry.thumbHeight;
}

/** Clicked on the track (outside the thumb): center the thumb on the click position. */
export function offsetForTrackClick(geometry: ScrollbarGeometry, y: number): number {
  const travel = geometry.trackHeight - geometry.thumbHeight;
  if (travel <= 0) return 0;
  const thumbTop = y - geometry.thumbHeight / 2 - geometry.trackTop;
  return Math.round((1 - thumbTop / travel) * geometry.scrollback);
}

/** Dragging: moving the thumb up by dy pixels (negative dy) scrolls further back into history. */
export function offsetForDrag(
  geometry: ScrollbarGeometry,
  startOffset: number,
  dy: number,
): number {
  const travel = geometry.trackHeight - geometry.thumbHeight;
  if (travel <= 0) return startOffset;
  return startOffset + Math.round((-dy / travel) * geometry.scrollback);
}
