import { BRAND_ACCENT, type Mode, tokenLiteral } from "@sigo/design-tokens";

export interface TerminalVisualTokens {
  readonly accent: string;
  readonly surfaceCard: string;
  readonly surfaceFloat: string;
  readonly fg: string;
  readonly fgMuted: string;
  readonly fgSubtle: string;
  readonly lineHair: string;
  readonly fillSelected: string;
}

function resolvedToken(name: string, mode: Mode, depth = 0): string {
  if (depth > 4) {
    return "";
  }
  const literal = tokenLiteral(name, mode) ?? "";
  const refMatch = /^var\(--([a-z0-9-]+)\)$/.exec(literal);
  if (refMatch?.[1]) {
    return resolvedToken(refMatch[1], mode, depth + 1);
  }
  return literal;
}

/**
 * Resolves semantic visual tokens from `@sigo/design-tokens` aligned with the `TerminalSearch`,
 * `TerminalViewport`, `TerminalOptionSettings`, `TerminalKeyboardAccess`, and `DeskAppearance`
 * design boards (ADR-0087 section 10).
 */
export function terminalVisualTokens(scheme: "dark" | "light" = "dark"): TerminalVisualTokens {
  const mode: Mode = scheme === "dark" ? "web-dark" : "web-light";
  return {
    accent: scheme === "dark" ? BRAND_ACCENT.dark : BRAND_ACCENT.light,
    surfaceCard: resolvedToken("surface-card", mode),
    surfaceFloat: resolvedToken("surface-float", mode),
    fg: resolvedToken("fg", mode),
    fgMuted: resolvedToken("fg-muted", mode),
    fgSubtle: resolvedToken("fg-subtle", mode),
    lineHair: resolvedToken("line-hair", mode),
    fillSelected: resolvedToken("fill-selected", mode),
  };
}

/** Canonical terminal font size choices matching `DeskAppearance` and `DP-080` (10..20 px). */
export const TERMINAL_FONT_SIZES = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20] as const;

/** Canonical bundled / system monospace font choices matching `DeskAppearance`. */
export const TERMINAL_FONT_FAMILIES = ["JetBrains Mono", "SF Mono", "Menlo", "Monaco"] as const;

/** Canonical Option-as-Alt choices matching `TerminalOptionSettings.dc.html`. */
export const TERMINAL_OPTION_CHOICES = [
  {
    value: "false",
    label: "Both sides native",
    description: "Option types characters and accents from your keyboard layout",
  },
  {
    value: "left",
    label: "Left side only as Alt",
    description: "Left Option sends terminal Alt combinations; right types accents",
  },
  {
    value: "right",
    label: "Right side only as Alt",
    description: "Right Option sends terminal Alt combinations; left types accents",
  },
  {
    value: "true",
    label: "Both sides as Alt",
    description: "Both Option keys send terminal Alt combinations",
  },
] as const;

/** Formats search status copy matching `TerminalSearch.dc.html`. */
export function formatSearchStatus(
  query: string,
  totalMatches: number,
  activeIndex: number,
): string {
  if (query.length === 0) {
    return "Search the current terminal's screen and loaded history";
  }
  if (totalMatches === 0) {
    return "No matches";
  }
  return `Item ${activeIndex} of ${totalMatches}`;
}
