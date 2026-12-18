import { BRAND_ACCENT, COLOR_TOKENS, RADIUS } from "@sigo/design-tokens";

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
