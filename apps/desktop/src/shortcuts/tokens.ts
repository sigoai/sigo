import { BRAND_ACCENT, RADIUS, type Mode } from "@sigo/design-tokens";

import { resolveNativeColor } from "../tokens.ts";

export interface ShortcutSurfaceTokens {
  readonly accent: string;
  readonly fgOnAccent: string;
  readonly danger: string;
  readonly fgOnDanger: string;
  readonly statusAttention: string;
  readonly surfaceGround: string;
  readonly surfaceCard: string;
  readonly surfaceGroup: string;
  readonly surfacePopover: string;
  readonly surfaceFloat: string;
  readonly fg: string;
  readonly fgMuted: string;
  readonly fgSubtle: string;
  readonly fgDisabled: string;
  readonly lineHair: string;
  readonly lineWell: string;
  readonly lineFocus: string;
  readonly fillRegular: string;
  readonly fillStrong: string;
  readonly fillFaint: string;
  readonly fillSelected: string;
  readonly fillScrim: string;
  readonly radiusPanel: number;
  readonly radiusCard: number;
  readonly radiusRow: number;
  readonly radiusTile: number;
  readonly radiusCapsule: number;
}

/**
 * Resolves semantic visual tokens from `@sigo/design-tokens` aligned with
 * `DeskPalette.dc.html` and `DeskKeyboardSettings.dc.html` (ADR-0087 section 10).
 */
export function shortcutSurfaceTokens(scheme: string = "dark"): ShortcutSurfaceTokens {
  const dark = scheme !== "light";
  const mode: Mode = dark ? "web-dark" : "web-light";
  return {
    accent: dark ? BRAND_ACCENT.dark : BRAND_ACCENT.light,
    fgOnAccent: resolveNativeColor("fg-on-accent", mode),
    danger: resolveNativeColor("danger", mode),
    fgOnDanger: resolveNativeColor("fg-on-danger", mode),
    statusAttention: resolveNativeColor("status-attention", mode),
    surfaceGround: resolveNativeColor("surface-ground", mode),
    surfaceCard: resolveNativeColor("surface-card", mode),
    surfaceGroup: resolveNativeColor("surface-group", mode),
    surfacePopover: resolveNativeColor("surface-popover", mode),
    surfaceFloat: resolveNativeColor("surface-float", mode),
    fg: resolveNativeColor("fg", mode),
    fgMuted: resolveNativeColor("fg-muted", mode),
    fgSubtle: resolveNativeColor("fg-subtle", mode),
    fgDisabled: resolveNativeColor("fg-disabled", mode),
    lineHair: resolveNativeColor("line-hair", mode),
    lineWell: resolveNativeColor("line-well", mode),
    lineFocus: resolveNativeColor("line-well-focus", mode),
    fillRegular: resolveNativeColor("fill-regular", mode),
    fillStrong: resolveNativeColor("fill-strong", mode),
    fillFaint: resolveNativeColor("fill-faint", mode),
    fillSelected: resolveNativeColor("fill-selected", mode),
    fillScrim: resolveNativeColor("fill-scrim", mode),
    radiusPanel: RADIUS.xl,
    radiusCard: RADIUS.card,
    radiusRow: RADIUS.md,
    radiusTile: RADIUS.sm,
    radiusCapsule: RADIUS.full,
  };
}
