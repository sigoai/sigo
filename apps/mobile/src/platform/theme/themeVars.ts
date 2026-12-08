import { generatedThemeClassTokens } from "./palette.generated.ts";
import type { ThemePalette } from "./palette.ts";

/** className token -> NativeWind CSS variable name. */
export function themeVarName(token: string): string {
  return `--color-${token}`;
}

/** Solid hex -> `"R G B"` channel string: alpha modifiers like `bg-fill-primary/15` only work with channel strings. */
function channels(value: string): string {
  return [1, 3, 5].map((index) => parseInt(value.slice(index, index + 2), 16)).join(" ");
}

/**
 * Palette -> CSS variables. Tokens marked `channels` by the generator (solid hex across all four variants)
 * are written as channel strings to match tailwind's `rgb(var(--x) / <alpha-value>)`; others pass through verbatim.
 * Slots absent on the current platform (optional keys) are omitted.
 */
export function toThemeVars(palette: ThemePalette): Record<string, string> {
  return Object.fromEntries(
    generatedThemeClassTokens.flatMap(({ token, key, channels: encode }) => {
      const value = palette[key];
      if (value === undefined) return [];
      return [[themeVarName(token), encode ? channels(value) : value]];
    }),
  );
}
