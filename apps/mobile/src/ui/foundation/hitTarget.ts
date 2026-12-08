import { iosMetrics } from "../../platform/theme/shape.generated.ts";

// Minimum hit target 44x44 (HIG, ADR-0203 decision 5). Pad smaller touchables with `hitSlop` without inflating visual size.
export const MIN_HIT_TARGET = iosMetrics["hit-target"];

/** Per-side padding needed to expand an edge length to 44 (rounded up, erring on the larger side). */
export function hitSlopFor(side: number): number {
  return Math.max(0, Math.ceil((MIN_HIT_TARGET - side) / 2));
}

/** Touchables with sufficient width but insufficient height (capsule/drop buttons): pad top and bottom to 44. */
export function verticalHitSlop(height: number): { top: number; bottom: number } {
  const slop = hitSlopFor(height);
  return { top: slop, bottom: slop };
}
