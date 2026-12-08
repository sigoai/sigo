// Pager geometry for SwipeTabs / SwipePager -- React-free pure functions, unit-testable.
// All values are layout px: the pager is not sized by its content, so height must be driven externally by fractional tab position.

/**
 * Fallback height for the pager before measurements arrive; cannot be 0: a 0-height pager measures page subtrees as 0,
 * and page height can only come back from measured pages, creating an unbreakable 0-height cycle.
 */
const BOOTSTRAP_HEIGHT = 1;

/**
 * Fractional tab position -> clip window height: linear interpolation between the two adjacent measured page heights.
 * `0` means not yet measured -- falls back to the other page's height, or BOOTSTRAP_HEIGHT if neither is measured.
 */
export function pageHeightAtPosition(heights: readonly number[], position: number): number {
  "worklet";
  const count = heights.length;
  if (count === 0) return BOOTSTRAP_HEIGHT;
  const clamped = Math.min(Math.max(position, 0), count - 1);
  const lowIndex = Math.floor(clamped);
  const low = heights[lowIndex] ?? 0;
  const high = heights[Math.ceil(clamped)] ?? 0;
  if (low <= 0) return Math.max(high, BOOTSTRAP_HEIGHT);
  if (high <= 0) return Math.max(low, BOOTSTRAP_HEIGHT);
  return low + (high - low) * (clamped - lowIndex);
}

/**
 * Height for the pager box itself: the tallest among all measured pages.
 * Split of responsibility with interpolated height: the outer clip window gets the interpolated height (changes every frame), while the pager box gets this height (constant during swipe).
 */
export function pagerBoxHeight(heights: readonly number[]): number {
  let tallest = BOOTSTRAP_HEIGHT;
  for (const height of heights) {
    if (height > tallest) tallest = height;
  }
  return tallest;
}

/** Whether this page should mount content right now: selected page plus one on each side = max range visible in a single swipe. */
export function isPageMounted(index: number, selectedIndex: number): boolean {
  return Math.abs(index - selectedIndex) <= 1;
}
