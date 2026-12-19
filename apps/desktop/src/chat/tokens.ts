import { BRAND_ACCENT, RADIUS, tokenColor, tokenLiteral } from "@sigo/design-tokens";

export type ChatTheme = "dark" | "light";

function resolveChatColor(name: string, mode: "web-dark" | "web-light"): string {
  const rgba = tokenColor(name, mode);
  if (rgba) {
    const r = Math.min(255, Math.max(0, Math.round(rgba.r * 255)));
    const g = Math.min(255, Math.max(0, Math.round(rgba.g * 255)));
    const b = Math.min(255, Math.max(0, Math.round(rgba.b * 255)));
    if (rgba.alpha >= 0.999) {
      return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
    }
    // oxlint-disable-next-line sigo/shell-visual-literal -- Serializes resolved @sigo/design-tokens RGBA for NSH native styles.
    return `rgba(${r}, ${g}, ${b}, ${rgba.alpha.toFixed(3)})`;
  }
  return tokenLiteral(name, mode) ?? "";
}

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
    surfaceGround: resolveChatColor("surface-ground", mode),
    surfaceCard: resolveChatColor("surface-card", mode),
    surfaceFloat: resolveChatColor("surface-float", mode),
    surfacePopover: resolveChatColor("surface-popover", mode),
    fg: resolveChatColor("fg", mode),
    fgMuted: resolveChatColor("fg-muted", mode),
    fgSubtle: resolveChatColor("fg-subtle", mode),
    fgOnPrimary: resolveChatColor("fg-on-primary", mode),
    fgDiffAdded: resolveChatColor("fg-diff-added", mode),
    fgDiffRemoved: resolveChatColor("fg-diff-removed", mode),
    fillPrimary: resolveChatColor("fill-primary", mode),
    fillRegular: resolveChatColor("fill-regular", mode),
    fillFaint: resolveChatColor("fill-faint", mode),
    fillHover: resolveChatColor("fill-hover", mode),
    fillSelected: resolveChatColor("fill-selected", mode),
    line: resolveChatColor("line", mode),
    lineHair: resolveChatColor("line-hair", mode),
    statusAttention: resolveChatColor("status-attention", mode),
    statusDone: resolveChatColor("status-done", mode),
    danger: resolveChatColor("danger", mode),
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
