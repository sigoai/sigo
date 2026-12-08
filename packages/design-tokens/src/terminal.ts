// Four desktop terminal color schemes (DeskAppearance): three fixed palettes plus "follow theme".
import { TERMINAL_SCHEMES, type TerminalPalette } from "./primitives.ts";

/** Terminal color preference: Sigo, High Contrast, Paper, or follow theme. */
export const TERMINAL_SCHEME_NAMES = ["sigo", "contrast", "paper", "theme"] as const;
export type TerminalScheme = (typeof TERMINAL_SCHEME_NAMES)[number];

/** Resolved palette name: "follow theme" maps dark to Sigo and light to Paper. */
export type TerminalPaletteName = keyof typeof TERMINAL_SCHEMES;

export function terminalPaletteName(
  scheme: TerminalScheme,
  theme: "dark" | "light",
): TerminalPaletteName {
  if (scheme !== "theme") return scheme;
  return theme === "dark" ? "sigo" : "paper";
}

export function terminalPalette(scheme: TerminalScheme, theme: "dark" | "light"): TerminalPalette {
  return TERMINAL_SCHEMES[terminalPaletteName(scheme, theme)];
}
