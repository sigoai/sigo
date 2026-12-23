// Button semantic vocabulary: type contract for web / mobile Button variant / size options.
// Names only, no style values -- each platform derives heights (CONTROL_HEIGHTS) and resolves colors from its own token slots.
// Platform implementations write `satisfies Record<ButtonVariant, ...>` / `Record<ButtonSize, ...>` so missing any name fails tsc.

/**
 * Button visual semantic variants.
 * `accent` is the solid brand-accent fill (accent + accent-foreground), the default primary CTA on mobile. Web and Desktop use `primary` (decision 0170).
 */
export const BUTTON_VARIANTS = [
  "accent",
  "primary",
  "secondary",
  "outline",
  "ghost",
  "link",
  "destructive",
] as const;
export type ButtonVariant = (typeof BUTTON_VARIANTS)[number];

/** Button size tiers. Pixel heights are chosen per platform. */
export const BUTTON_SIZES = ["small", "regular", "large"] as const;
export type ButtonSize = (typeof BUTTON_SIZES)[number];
