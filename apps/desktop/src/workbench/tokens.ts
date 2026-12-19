import { BRAND_ACCENT, RADIUS, tokenColor, tokenLiteral } from "@sigo/design-tokens";

export type WorkbenchTheme = "dark" | "light";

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

export interface WorkbenchVisualTokens {
  readonly accent: string;
  readonly surfaceGround: string;
  readonly surfaceCard: string;
  readonly surfacePane: string;
  readonly surfaceModal: string;
  readonly surfacePopover: string;
  readonly fg: string;
  readonly fgMuted: string;
  readonly fgSubtle: string;
  readonly lineHair: string;
  readonly lineFocus: string;
  readonly fillSelected: string;
  readonly fillRegular: string;
  readonly statusAttention: string;
  readonly statusDone: string;
  readonly danger: string;
  readonly cardRadius: number;
  readonly panelRadius: number;
  readonly rowRadius: number;
}

/**
 * Resolves workbench semantic visual tokens from `@sigo/design-tokens` aligned with
 * `DeskShell`, `PaneCard`, `TerminalPeek`, `MainUndoClose`, and `DeskNewTerminal` (ADR-0087 §10).
 */
export function workbenchTokens(theme: string): WorkbenchVisualTokens {
  const normalized: WorkbenchTheme = theme === "light" ? "light" : "dark";
  const mode = normalized === "dark" ? "web-dark" : "web-light";
  return {
    accent: normalized === "dark" ? BRAND_ACCENT.dark : BRAND_ACCENT.light,
    surfaceGround: resolveNativeColor("surface-ground", mode),
    surfaceCard: resolveNativeColor("surface-card", mode),
    surfacePane: resolveNativeColor("surface-pane", mode),
    surfaceModal: resolveNativeColor("surface-modal", mode),
    surfacePopover: resolveNativeColor("surface-popover", mode),
    fg: resolveNativeColor("fg", mode),
    fgMuted: resolveNativeColor("fg-muted", mode),
    fgSubtle: resolveNativeColor("fg-subtle", mode),
    lineHair: resolveNativeColor("line-hair", mode),
    lineFocus: resolveNativeColor("line-well-focus", mode),
    fillSelected: resolveNativeColor("fill-selected", mode),
    fillRegular: resolveNativeColor("fill-regular", mode),
    statusAttention: resolveNativeColor("status-attention", mode),
    statusDone: resolveNativeColor("status-done", mode),
    danger: resolveNativeColor("danger", mode),
    cardRadius: RADIUS.card,
    panelRadius: RADIUS.xl,
    rowRadius: RADIUS.md,
  };
}

/**
 * Maps canonical GLOSSARY.md agent states (`Needs you`, `In progress`, `Done`, `Idle`, `Error`)
 * to their semantic design token color (decision 0008: blue `status-active` is exclusively for
 * `In progress` via this helper).
 */
export function agentStateColor(agentState: string, theme: string): string {
  const mode = theme === "light" ? "web-light" : "web-dark";
  switch (agentState) {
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

/** Spring preset matching NSH native controls for discrete UI transitions (Gate 9). */
export const WORKBENCH_SPRING = { stiffness: 320, damping: 28 } as const;
