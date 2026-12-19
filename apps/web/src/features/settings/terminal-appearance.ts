import { terminalPalette, terminalPaletteName, type TerminalPalette } from "@sigo/design-tokens";

const ANSI_SLOTS = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const;

export interface TerminalTheme {
  background: string;
  foreground: string;
  cursor: string;
  [slot: string]: string | undefined;
}

import {
  readAppearance,
  resolvedTheme,
  type Appearance,
  type ResolvedTheme,
  type TerminalFont,
} from "./appearance.ts";

// Terminal appearance (DeskAppearance "Terminal" section) mapped onto the terminal view (@sigo/terminal-view): font family and color scheme.
// Font size comes directly from preferences as a number without conversion.

interface TerminalFontOption {
  value: TerminalFont;
  label: string;
  /** CSS font family name for local fonts; undefined for the bundled font (JetBrains Mono). */
  local?: string;
}

export const TERMINAL_FONTS: readonly TerminalFontOption[] = [
  { value: "jetbrains-mono", label: "JetBrains Mono" },
  { value: "sf-mono", label: "SF Mono", local: "SF Mono" },
  // Commercial font, not bundled.
  { value: "berkeley-mono", label: "Berkeley Mono", local: "Berkeley Mono" },
];

function rootFontMono() {
  return (
    getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim() || "monospace"
  );
}

/** Terminal font family: local font precedes `--font-mono` (starting with bundled JetBrains Mono), falling back on missing glyphs. */
export function terminalFontFamily(font: TerminalFont) {
  const local = TERMINAL_FONTS.find(({ value }) => value === font)?.local;
  return local ? `"${local}", ${rootFontMono()}` : rootFontMono();
}

const installed = new Map<string, boolean>();
const PROBE_TEXT = "mmmmmmmmmmlli1WW@#";

/**
 * Whether a given font is installed locally. `document.fonts.check` always returns true for local font names without an @font-face,
 * so measure glyph width instead: combine the font with three generic fallbacks and consider it installed if any width differs from the bare fallback.
 * Treated as uninstalled when OffscreenCanvas is unavailable (e.g. test environments).
 */
export function localFontInstalled(name: string): boolean {
  const known = installed.get(name);
  if (known !== undefined) return known;
  let result = false;
  if (typeof OffscreenCanvas !== "undefined") {
    const context = new OffscreenCanvas(1, 1).getContext("2d");
    if (context) {
      const width = (font: string) => {
        context.font = `72px ${font}`;
        return context.measureText(PROBE_TEXT).width;
      };
      result = ["monospace", "serif", "sans-serif"].some(
        (fallback) => width(`"${name}", ${fallback}`) !== width(fallback),
      );
    }
  }
  installed.set(name, result);
  return result;
}

/** Whether a font option is selectable on this computer: bundled fonts are always available, local fonts must be installed. */
export function terminalFontAvailable(font: TerminalFont) {
  const local = TERMINAL_FONTS.find(({ value }) => value === font)?.local;
  return local === undefined || localFontInstalled(local);
}

/** Palette name resolved from color preferences (used to decide whether to recreate the terminal on theme change). */
export function terminalLook(appearance: Appearance, theme: ResolvedTheme) {
  return terminalPaletteName(appearance.terminalScheme, theme);
}

/** Current terminal color scheme (palette name): changes require reconnecting to replay output with the new palette. */
export type TerminalLook = ReturnType<typeof terminalLook>;

export function currentTerminalPalette(appearance: Appearance, theme: ResolvedTheme) {
  return terminalPalette(appearance.terminalScheme, theme);
}

/** Convert a palette into a terminal-view theme; cursor matches foreground and 16 colors map to ANSI_SLOTS in order. */
export function terminalTheme(palette: TerminalPalette): TerminalTheme {
  return {
    background: palette.background,
    foreground: palette.foreground,
    cursor: palette.foreground,
    ...Object.fromEntries(ANSI_SLOTS.map((slot, index) => [slot, palette.ansi[index]])),
  };
}

/**
 * Resolve terminal palette from appearance preferences (DeskAppearance "Terminal · Color scheme"). Changing color scheme clears the terminal screen,
 * so TerminalObserver reconnects and replays output when scheme or theme changes; font family and size can update in place.
 */
export function currentTerminalLook() {
  const appearance = readAppearance();
  const theme = resolvedTheme(appearance.theme);
  return {
    look: terminalLook(appearance, theme),
    theme: terminalTheme(currentTerminalPalette(appearance, theme)),
    fontFamily: terminalFontFamily(appearance.terminalFont),
  };
}
