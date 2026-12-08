// LineTabs indicator / auto-scroll geometry -- React-free pure functions, decoupled from rendering and unit-testable.
// Coordinates are in layout px: x is relative to scroll content left edge, offset is ScrollView scroll distance.

/** Horizontal geometry of a single trigger in content coordinates (measured via onLayout). */
export interface LineTabMetrics {
  readonly x: number;
  readonly width: number;
}

/** Padding (px) kept on either side when scrolling the selected item into view, peeking adjacent tabs. */
export const REVEAL_PADDING = 16;

/**
 * Layout map -> indicator geometry for the selected item.
 * Returns null if unmeasured (first frame / options just changed) or zero-width so callers stay put instead of jumping to x=0.
 */
export function indicatorMetrics(
  layouts: Readonly<Record<string, LineTabMetrics>>,
  value: string,
): LineTabMetrics | null {
  const measured = layouts[value];
  if (measured === undefined || measured.width <= 0) return null;
  return measured;
}

/**
 * Layout map -> measured array ordered by render sequence, keeping `null` for unmeasured slots.
 * Keeps placeholders instead of filtering: the indicator interpolates by fractional tab index, so dropping missing items shifts subsequent indices.
 */
export function orderedMetrics(
  layouts: Readonly<Record<string, LineTabMetrics>>,
  optionKeys: readonly string[],
): readonly (LineTabMetrics | null)[] {
  return optionKeys.map((key) => indicatorMetrics(layouts, key));
}

/** Checks whether two ordered measurement arrays are equivalent -- bailout comparison before writing the UI-thread copy. */
export function sameOrderedMetrics(
  a: readonly (LineTabMetrics | null)[],
  b: readonly (LineTabMetrics | null)[],
): boolean {
  if (a.length !== b.length) return false;
  return a.every((left, index) => {
    const right = b[index];
    if (left === null || left === undefined) return right === null || right === undefined;
    if (right === null || right === undefined) return false;
    return left.x === right.x && left.width === right.width;
  });
}

/**
 * Fractional tab position -> indicator geometry: linearly interpolates between adjacent items.
 * Clamps out-of-bounds to endpoints; falls back to the other item if one neighbor lacks measurements; returns null if both are unmeasured.
 */
export function indicatorAtPosition(
  metrics: readonly (LineTabMetrics | null)[],
  position: number,
): LineTabMetrics | null {
  "worklet";
  const count = metrics.length;
  if (count === 0) return null;
  const clamped = Math.min(Math.max(position, 0), count - 1);
  const lowIndex = Math.floor(clamped);
  const low = metrics[lowIndex] ?? null;
  const high = metrics[Math.ceil(clamped)] ?? null;
  if (low === null) return high;
  if (high === null) return low;
  const ratio = clamped - lowIndex;
  return {
    x: low.x + (high.x - low.x) * ratio,
    width: low.width + (high.width - low.width) * ratio,
  };
}

/** Right edge covered by the current options; only considers keys in `optionKeys`, ignoring stale measurements from removed options. */
export function contentExtent(
  layouts: Readonly<Record<string, LineTabMetrics>>,
  optionKeys: readonly string[],
): number {
  let extent = 0;
  for (const key of optionKeys) {
    const measured = layouts[key];
    if (measured === undefined) continue;
    const right = measured.x + measured.width;
    if (right > extent) extent = right;
  }
  return extent;
}

/** Viewport state needed for a scroll decision. */
export interface LineTabsViewport {
  readonly viewportWidth: number;
  readonly contentWidth: number;
  readonly offset: number;
}

/**
 * Target scroll offset when the selected item is not fully visible; returns null (no scroll) if already fully visible or already at target.
 * Left overflow takes precedence over right overflow: items wider than the viewport align to the left edge so the label start stays readable.
 */
export function scrollOffsetToReveal(
  item: LineTabMetrics,
  { viewportWidth, contentWidth, offset }: LineTabsViewport,
): number | null {
  if (viewportWidth <= 0) return null;

  const left = item.x - REVEAL_PADDING;
  const right = item.x + item.width + REVEAL_PADDING;
  let target: number;
  if (left < offset) target = left;
  else if (right > offset + viewportWidth) target = Math.min(right - viewportWidth, left);
  else return null;

  const maxOffset = Math.max(0, contentWidth - viewportWidth);
  const clamped = Math.min(Math.max(target, 0), maxOffset);
  return clamped === offset ? null : clamped;
}
