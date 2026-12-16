// Terminal canvas and ANSI palette primitives shared across platforms.
import type { Schemes } from "./primitives-helpers.ts";

/** Terminal canvas: shared across all three platforms, themed with appearance (Main / DeskStatePanes `--term-*`). */
export const TERMINAL: Schemes<{
  readonly background: string;
  readonly foreground: string;
  readonly dim: string;
}> = {
  dark: { background: "#0B0B0D", foreground: "#D4D4D9", dim: "#8A8A93" },
  light: { background: "#FCFCFD", foreground: "#27272A", dim: "#6B6B75" },
};

/** 16 ANSI colors, ordered per SGR 30-37 / 90-97. */
export type AnsiPalette = readonly [
  black: string,
  red: string,
  green: string,
  yellow: string,
  blue: string,
  magenta: string,
  cyan: string,
  white: string,
  brightBlack: string,
  brightRed: string,
  brightGreen: string,
  brightYellow: string,
  brightBlue: string,
  brightMagenta: string,
  brightCyan: string,
  brightWhite: string,
];

export interface TerminalPalette {
  readonly background: string;
  readonly foreground: string;
  readonly dim: string;
  readonly ansi: AnsiPalette;
}

/**
 * Desktop terminal schemes (DeskAppearance terminal colors). Background, foreground, dim, and ANSI green / amber come from the board card previews;
 * remaining ANSI colors are filled in at the same luminance to pass the contrast gate (foreground, dim, and chromatic ANSI >= 4.5:1 on each scheme background).
 * Sigo and Paper match the dark / light tiers of follow-theme `TERMINAL` (Paper uses `TERMINAL.light` #FCFCFD;
 * the board card wrote #FBFBFC, one step away, so we keep the existing cross-platform terminal background). Follow-theme is not a fourth scheme; see `terminalPalette`.
 */
export const TERMINAL_SCHEMES: {
  readonly sigo: TerminalPalette;
  readonly contrast: TerminalPalette;
  readonly paper: TerminalPalette;
} = {
  sigo: {
    ...TERMINAL.dark,
    ansi: [
      "#2A2A30",
      "#F07070",
      "#45C07F",
      "#F2A33A",
      "#6FA3FF",
      "#C98BF0",
      "#4FC1D6",
      "#D4D4D9",
      TERMINAL.dark.dim,
      "#FF9494",
      "#6FD9A0",
      "#FFC266",
      "#98B9FF",
      "#DDAAF7",
      "#7DD8E8",
      "#F4F4F6",
    ],
  },
  contrast: {
    background: "#000000",
    foreground: "#FFFFFF",
    dim: "#B5B5BD",
    ansi: [
      "#3F3F46",
      "#FF7A7A",
      "#5BE08F",
      "#FFC266",
      "#8AB4FF",
      "#E59CFF",
      "#6EE7F2",
      "#E4E4E7",
      "#B5B5BD",
      "#FFA3A3",
      "#8CF0B4",
      "#FFD999",
      "#B3CDFF",
      "#F0C2FF",
      "#A5F3FC",
      "#FFFFFF",
    ],
  },
  paper: {
    ...TERMINAL.light,
    ansi: [
      "#27272A",
      "#B91C1C",
      "#15803D",
      "#B45309",
      "#1D4ED8",
      "#A21CAF",
      "#0E7490",
      "#A1A1AA",
      TERMINAL.light.dim,
      "#991B1B",
      "#166534",
      "#92400E",
      "#1E40AF",
      "#86198F",
      "#155E75",
      "#D4D4D8",
    ],
  },
};
