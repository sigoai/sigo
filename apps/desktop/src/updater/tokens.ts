import { BRAND_ACCENT, COLOR_TOKENS, RADIUS } from "@sigo/design-tokens";

import { resolveNativeColor } from "../tokens.ts";

/**
 * Semantic design token references aligned with DeskUpdateComplete, DeskSettingsGeneral, and
 * DeskComputerOffline design boards (ADR-0087 section 10).
 */
export interface UpdaterThemeTokens {
  readonly accent: string;
  readonly cardRadius: number;
  readonly capsuleRadius: number;
  readonly surfaceCardToken: string;
  readonly fgToken: string;
  readonly fgMutedToken: string;
  readonly dangerToken: string;
}

export interface UpdaterVisualTokens {
  readonly accent: string;
  readonly surfaceCard: string;
  readonly fg: string;
  readonly fgMuted: string;
  readonly lineHair: string;
  readonly fillRegular: string;
  readonly fillSelected: string;
  readonly danger: string;
  readonly cardRadius: number;
  readonly capsuleRadius: number;
}

export function updaterThemeTokens(): UpdaterThemeTokens {
  return {
    accent: BRAND_ACCENT.dark,
    cardRadius: RADIUS.card,
    capsuleRadius: RADIUS.full,
    surfaceCardToken: COLOR_TOKENS["surface-card"].usage,
    fgToken: COLOR_TOKENS.fg.usage,
    fgMutedToken: COLOR_TOKENS["fg-muted"].usage,
    dangerToken: COLOR_TOKENS.danger.usage,
  };
}

export function updaterVisualTokens(scheme: "dark" | "light" = "dark"): UpdaterVisualTokens {
  const mode = scheme === "dark" ? "web-dark" : "web-light";
  return {
    accent: scheme === "dark" ? BRAND_ACCENT.dark : BRAND_ACCENT.light,
    surfaceCard: resolveNativeColor("surface-card", mode),
    fg: resolveNativeColor("fg", mode),
    fgMuted: resolveNativeColor("fg-muted", mode),
    lineHair: resolveNativeColor("line-hair", mode),
    fillRegular: resolveNativeColor("fill-regular", mode),
    fillSelected: resolveNativeColor("fill-selected", mode),
    danger: resolveNativeColor("danger", mode),
    cardRadius: RADIUS.card,
    capsuleRadius: RADIUS.full,
  };
}
