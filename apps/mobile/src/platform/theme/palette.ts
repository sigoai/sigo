import { generatedPalettes, type GeneratedThemePalette } from "./palette.generated.ts";
import type { ResolvedTheme } from "./themePreference.ts";
import type { MobilePlatform } from "./themeState.ts";

/** Palette key = camelCase of className token (`fill-regular` -> `fillRegular`). */
export type ThemePalette = GeneratedThemePalette;

export function paletteFor(theme: ResolvedTheme, platform: MobilePlatform): ThemePalette {
  return generatedPalettes[platform][theme];
}

/** Palette keys present across all four platform/theme variants; use when indexing dynamically to guarantee a string. */
export type ThemeColorKey = {
  [Key in keyof ThemePalette]-?: undefined extends ThemePalette[Key] ? never : Key;
}[keyof ThemePalette];
