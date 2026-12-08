import { MAX_SPLIT_WEIGHT } from "@sigo/layout/contract";

// Split-weight conversion for divider dragging: Panes share a group's space by flex weights; dragging updates only the pair
// flanking the divider, keeping their weight sum constant and leaving sibling nodes untouched. Nodes without a weight default to 1 (matching CSS flex-grow).

/** Minimum pixel size kept for a Pane after dragging; when the cell grid and Pane header need more space, the measured floor wins. */
export const MIN_PANE_PIXELS = 96;

/** Keep four decimal places on weights to avoid writing floating-point noise into the layout document. */
function round(weight: number) {
  return Math.round(weight * 10_000) / 10_000;
}

export interface DragStart {
  /** Index of the child on the left (or top) of the divider; right (or bottom) is index + 1. */
  index: number;
  /** Weights of the whole group at drag start. */
  weights: readonly number[];
  /** Actual pixel sizes of the two children flanking the divider at drag start. */
  before: number;
  after: number;
  minBefore?: number;
  minAfter?: number;
}

/** Updated weights for the whole group after moving the pointer by delta pixels along the main axis. */
export function dragWeights(start: DragStart, delta: number): number[] {
  const { index, weights: stored, before, after } = start;
  const originalFirst = stored[index];
  const originalSecond = stored[index + 1];
  const pixels = before + after;
  if (originalFirst === undefined || originalSecond === undefined || pixels <= 0 || delta === 0)
    return [...stored];
  const { minBefore = MIN_PANE_PIXELS, minAfter = MIN_PANE_PIXELS } = start;
  if (pixels <= minBefore + minAfter) return [...stored];
  const size = Math.min(Math.max(before + delta, minBefore), pixels - minAfter);
  if (size === before) return [...stored];
  const share = size / pixels;
  // Find the adjusted max weight in dimensionless ratios first so adding two huge weights cannot overflow.
  const largest = stored.reduce((max, weight) => Math.max(max, weight), 0);
  const untouched = stored.reduce(
    (max, weight, position) =>
      position === index || position === index + 1 ? max : Math.max(max, weight),
    0,
  );
  const pairPeak =
    (originalFirst / largest + originalSecond / largest) * Math.max(share, 1 - share);
  const scale = Math.max(1, (largest / MAX_SPLIT_WEIGHT) * pairPeak, untouched / MAX_SPLIT_WEIGHT);
  // Division near the cap can round up; shrink the whole group by one more floating-point step if needed.
  const divisor = untouched / scale > MAX_SPLIT_WEIGHT ? scale * (1 + Number.EPSILON) : scale;
  const pair = originalFirst / divisor + originalSecond / divisor;
  const first = pair * share;
  const rounded = round(first);
  const remainder = round(pair - rounded);
  const keepRounded = rounded > 0 && remainder > 0;
  return stored.map((weight, position) => {
    if (position === index) return keepRounded ? rounded : first || Number.MIN_VALUE;
    if (position === index + 1)
      return keepRounded ? remainder : pair * (1 - share) || Number.MIN_VALUE;
    // Preserve the minimum positive float only for underflowing items; keep the same group scale factor for all others.
    return weight / divisor || Number.MIN_VALUE;
  });
}

/** Percentage share of the left (or top) side in this pair, used for screen-reader aria-valuenow. */
export function pairPercent(weights: readonly number[], index: number): number {
  const first = weights[index] ?? 1;
  const second = weights[index + 1] ?? 1;
  const max = Math.max(first, second);
  return Math.round((first / max / (first / max + second / max)) * 100);
}
