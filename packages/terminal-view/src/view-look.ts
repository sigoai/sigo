// Appearance -> colors and metrics for screen mirror and renderer: convert theme colors to wasm colors and fill defaults for missing colors.
import { ANSI_SLOTS, wasmColor } from "./appearance.ts";
import type { TerminalAppearance, TerminalTheme } from "./appearance.ts";
import type { ExternalRendererLook, TerminalModelColors } from "./model.ts";
import type { CellMetrics } from "./pointer/paint.ts";

/** Default background, cursor, and selection colors when omitted by theme (matches ghostty-web renderer defaults so look stays unchanged). */
const DEFAULT_BACKGROUND = "#1e1e1e";
const DEFAULT_CURSOR = "#ffffff";
const DEFAULT_SELECTION_BACKGROUND = "#d4d4d4";
const DEFAULT_SELECTION_FOREGROUND = "#1e1e1e";

/** Theme colors for the screen mirror: default foreground + 16-color palette (0 when omitted by theme). */
export function modelColors(theme: TerminalTheme): TerminalModelColors {
  return {
    foreground: wasmColor(theme.foreground),
    palette: ANSI_SLOTS.map((slot) => wasmColor(theme[slot])),
  };
}

export interface RendererLookInput {
  readonly cols: number;
  readonly rows: number;
  readonly cell: CellMetrics;
  readonly appearance: TerminalAppearance;
  /** Override default background color (pane card surface); follows theme when undefined. */
  readonly surface: string | undefined;
  readonly focused: boolean;
  readonly dpr: number;
}

/** Appearance pushed to the renderer: grid dimensions, cell metrics, font, theme colors (with defaults for missing entries), and cursor state. */
export function rendererLook({
  cols,
  rows,
  cell,
  appearance,
  surface,
  focused,
  dpr,
}: RendererLookInput): ExternalRendererLook {
  const { width, height, baseline } = cell;
  const { theme, fontFamily, fontSize, cursorStyle } = appearance;
  const colors = modelColors(theme);
  return {
    cols,
    rows,
    cellWidth: width,
    cellHeight: height,
    baseline,
    dpr,
    fontFamily,
    fontSize,
    foreground: colors.foreground ?? 0,
    background: wasmColor(surface ?? theme.background ?? DEFAULT_BACKGROUND),
    cursor: wasmColor(theme.cursor ?? DEFAULT_CURSOR),
    palette: colors.palette ?? [],
    cursorStyle,
    focused,
    cursorBlink: appearance.cursorBlink,
    selectionBackground: wasmColor(theme.selectionBackground ?? DEFAULT_SELECTION_BACKGROUND),
    selectionForeground: wasmColor(theme.selectionForeground ?? DEFAULT_SELECTION_FOREGROUND),
  };
}
