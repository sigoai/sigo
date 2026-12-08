// The only theme file importing nativewind: `vars()` encodes each palette into CSS variables mounted on ThemeProvider's root View.
// Built once per platform/theme pair so switching themes only swaps the root View's style reference.
import { vars } from "nativewind";

import { generatedPalettes } from "./palette.generated.ts";
import type { ResolvedTheme } from "./themePreference.ts";
import type { MobilePlatform } from "./themeState.ts";
import { toThemeVars } from "./themeVars.ts";

export const themeVarStyles: Record<
  MobilePlatform,
  Record<ResolvedTheme, ReturnType<typeof vars>>
> = {
  ios: {
    dark: vars(toThemeVars(generatedPalettes.ios.dark)),
    light: vars(toThemeVars(generatedPalettes.ios.light)),
  },
  android: {
    dark: vars(toThemeVars(generatedPalettes.android.dark)),
    light: vars(toThemeVars(generatedPalettes.android.light)),
  },
};
