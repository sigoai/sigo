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

/** Props that color the caret, selection handles and selection highlight of a raw `TextInput`. */
export type TextSelectionColors =
  | { readonly selectionColor: string }
  | {
      readonly selectionColor: string;
      readonly cursorColor: string;
      readonly selectionHandleColor: string;
    };

/**
 * Android paints `selectionColor` as the highlight behind the selected text and reuses it for the caret and the
 * handles, so the highlight takes the dim accent there and the caret and handles are set apart. iOS derives its own
 * translucent highlight from the one color.
 */
export function textSelectionColors(
  colors: ThemePalette,
  platform: MobilePlatform,
): TextSelectionColors {
  if (platform === "android")
    return {
      selectionColor: colors.accentDim,
      cursorColor: colors.accent,
      selectionHandleColor: colors.accent,
    };
  return { selectionColor: colors.accent };
}
