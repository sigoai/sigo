// Three radius categories (ADR-0203 decision 5, aligned with iOS 27):
// - fixed: containers and text input shells use named `RAD` tiers (generated from `RADIUS` in `packages/design-tokens`);
// - capsule: fixed-height controls (buttons / pills / segmented / search / drop buttons) always use h/2 via `capsule(h)` / `capsuleShape(h)`;
// - concentric: inner blocks nested inside an outer frame stay concentric via `concentric(outer, inset)`.
// Formulas match `capsuleRadius` / `concentricRadius` in design-tokens (shells do not import the token package, ADR-0184).
import { fixedRadius } from "../../platform/theme/shape.generated.ts";

export const RAD = fixedRadius;

export function capsule(height: number): number {
  return height / 2;
}

export function concentric(outer: number, inset: number): number {
  return Math.max(0, outer - inset);
}

// Shape for fixed-height capsule controls - single source for height and radius: callers supply height, radius follows as h/2.
export function capsuleShape(height: number): { height: number; borderRadius: number } {
  return { height, borderRadius: capsule(height) };
}
