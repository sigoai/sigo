import { paletteFor, type ThemePalette } from "./palette.ts";
import { useMobilePlatform, useResolvedTheme } from "./themeState.ts";

/** Single entry point for imperative color reads (RN style / icon color / native control tint). */
export function useThemeColors(): ThemePalette {
  return paletteFor(useResolvedTheme(), useMobilePlatform());
}
