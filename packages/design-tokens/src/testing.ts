/**
 * `@sigo/design-tokens/testing`: evaluator for the contrast gate.
 * Exposes only pure functions that resolve tokens to sRGB for gating; excluded from app bundles.
 */
export { composite, contrastRatio, isInGamut, withAlpha } from "./color.ts";
export { tokenColor, tokenLiteral } from "./resolve.ts";
