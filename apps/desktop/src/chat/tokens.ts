import { BRAND_ACCENT, RADIUS } from "@sigo/design-tokens";

import { resolveNativeColor } from "../tokens.ts";

export type ChatTheme = "dark" | "light";

export interface ChatVisualTokens {
  readonly accent: string;
  readonly surfaceGround: string;
  readonly surfaceCard: string;
  readonly surfaceFloat: string;
  readonly surfacePopover: string;
  readonly fg: string;
  readonly fgMuted: string;
  readonly fgSubtle: string;
  readonly fgOnPrimary: string;
  readonly fgDiffAdded: string;
  readonly fgDiffRemoved: string;
  readonly fillPrimary: string;
  readonly fillRegular: string;
  readonly fillFaint: string;
  readonly fillHover: string;
  readonly fillSelected: string;
  readonly line: string;
  readonly lineHair: string;
  readonly statusAttention: string;
  readonly statusDone: string;
  readonly danger: string;
  readonly radiusCard: number;
  readonly radiusBubble: number;
  readonly radiusRow: number;
  readonly radiusCapsule: number;
}

/**
 * Resolves Chat visual tokens from `@sigo/design-tokens` matching `ChatThread`, `ChatComposer`,
 * `ChatBlocks`, `ChatToolRow`, `ChatToolGroup`, `ChatAgentSettings`, and `ChatTextSize`
 * (ADR-0087 §10).
 */
export function chatTokens(theme: string): ChatVisualTokens {
  const normalized: ChatTheme = theme === "light" ? "light" : "dark";
  const mode = normalized === "dark" ? "web-dark" : "web-light";
  return {
    accent: normalized === "dark" ? BRAND_ACCENT.dark : BRAND_ACCENT.light,
    surfaceGround: resolveNativeColor("surface-ground", mode),
    surfaceCard: resolveNativeColor("surface-card", mode),
    surfaceFloat: resolveNativeColor("surface-float", mode),
    surfacePopover: resolveNativeColor("surface-popover", mode),
    fg: resolveNativeColor("fg", mode),
    fgMuted: resolveNativeColor("fg-muted", mode),
    fgSubtle: resolveNativeColor("fg-subtle", mode),
    fgOnPrimary: resolveNativeColor("fg-on-primary", mode),
    fgDiffAdded: resolveNativeColor("fg-diff-added", mode),
    fgDiffRemoved: resolveNativeColor("fg-diff-removed", mode),
    fillPrimary: resolveNativeColor("fill-primary", mode),
    fillRegular: resolveNativeColor("fill-regular", mode),
    fillFaint: resolveNativeColor("fill-faint", mode),
    fillHover: resolveNativeColor("fill-hover", mode),
    fillSelected: resolveNativeColor("fill-selected", mode),
    line: resolveNativeColor("line", mode),
    lineHair: resolveNativeColor("line-hair", mode),
    statusAttention: resolveNativeColor("status-attention", mode),
    statusDone: resolveNativeColor("status-done", mode),
    danger: resolveNativeColor("danger", mode),
    radiusCard: RADIUS.card,
    radiusBubble: RADIUS.xl,
    radiusRow: RADIUS.md,
    radiusCapsule: RADIUS.full,
  };
}

export interface ChatFontMetrics {
  readonly bodyPx: number;
  readonly bodyLineHeight: number;
  readonly secondaryPx: number;
  readonly captionPx: number;
}

/**
 * Computes Chat text sizes derived from the pane's Font size (`ChatTextSize.dc.html`, decision
 * 0114 & 0116): body = pane font size (14 px default), secondary = body - 2 px, caption = body - 3 px,
 * with a 10 px minimum floor.
 */
export function chatFontMetrics(paneFontSizePx: number): ChatFontMetrics {
  const bodyPx = Math.min(20, Math.max(10, Math.round(paneFontSizePx)));
  return {
    bodyPx,
    bodyLineHeight: Math.round(bodyPx * 1.57),
    secondaryPx: Math.max(10, bodyPx - 2),
    captionPx: Math.max(10, bodyPx - 3),
  };
}
