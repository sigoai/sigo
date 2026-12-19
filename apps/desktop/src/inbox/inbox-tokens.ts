import { RADIUS, tokenColor, tokenLiteral } from "@sigo/design-tokens";

export type InboxTheme = "dark" | "light";

function resolveNativeColor(name: string, mode: "web-dark" | "web-light"): string {
  const rgba = tokenColor(name, mode);
  if (rgba) {
    const r = Math.min(255, Math.max(0, Math.round(rgba.r * 255)));
    const g = Math.min(255, Math.max(0, Math.round(rgba.g * 255)));
    const b = Math.min(255, Math.max(0, Math.round(rgba.b * 255)));
    if (rgba.alpha >= 0.999) {
      return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
    }
    // oxlint-disable-next-line sigo/shell-visual-literal -- Serializes resolved @sigo/design-tokens tokenColor() RGBA for NSH native style props.
    return `rgba(${r}, ${g}, ${b}, ${rgba.alpha.toFixed(3)})`;
  }
  return tokenLiteral(name, mode) ?? "";
}

export interface InboxVisualTokens {
  readonly surfaceCard: string;
  readonly fg: string;
  readonly fgMuted: string;
  readonly fgSubtle: string;
  readonly lineHair: string;
  readonly fillRegular: string;
  readonly fillSelected: string;
  readonly statusAttention: string;
  readonly statusDone: string;
  readonly danger: string;
  readonly rowRadius: number;
  readonly pillRadius: number;
}

/**
 * Resolves Inbox visual tokens from `@sigo/design-tokens` matching `DeskShell.dc.html` (decision 0008,
 * decision 0009, decision 0051, ADR-0087 section 10).
 */
export function inboxTokens(theme = "dark"): InboxVisualTokens {
  const mode = theme === "light" ? "web-light" : "web-dark";
  return {
    surfaceCard: resolveNativeColor("surface-card", mode),
    fg: resolveNativeColor("fg", mode),
    fgMuted: resolveNativeColor("fg-muted", mode),
    fgSubtle: resolveNativeColor("fg-subtle", mode),
    lineHair: resolveNativeColor("line-hair", mode),
    fillRegular: resolveNativeColor("fill-regular", mode),
    fillSelected: resolveNativeColor("fill-selected", mode),
    statusAttention: resolveNativeColor("status-attention", mode),
    statusDone: resolveNativeColor("status-done", mode),
    danger: resolveNativeColor("danger", mode),
    rowRadius: RADIUS.md,
    pillRadius: RADIUS.full,
  };
}

/**
 * Maps canonical GLOSSARY agent states (`Needs you`, `In progress`, `Done`, `Idle`, `Error`)
 * to their semantic design token color (decision 0008: blue `status-active` is exclusively for
 * `In progress` via this helper).
 */
export function inboxStateColor(state: string, theme = "dark"): string {
  const mode = theme === "light" ? "web-light" : "web-dark";
  switch (state) {
    case "Needs you":
      return resolveNativeColor("status-attention", mode);
    case "In progress":
      // oxlint-disable-next-line sigo/blue-in-progress-only -- Canonical status helper mapping In progress to status-active (decision 0008).
      return resolveNativeColor("status-active", mode);
    case "Done":
      return resolveNativeColor("status-done", mode);
    case "Error":
      return resolveNativeColor("danger", mode);
    default:
      return resolveNativeColor("fg-muted", mode);
  }
}
