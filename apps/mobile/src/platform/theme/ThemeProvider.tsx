import type { ReactNode } from "react";
import { Platform, useColorScheme, View } from "react-native";

import { paletteFor } from "./palette.ts";
import { resolveTheme, type ResolvedTheme } from "./themePreference.ts";
import { PlatformContext, ThemeContext, type MobilePlatform } from "./themeState.ts";
import { themeVarStyles } from "./themeVarStyles.ts";

/** Platform for the current process: selects the ios or android palette and type ramp. */
const PLATFORM: MobilePlatform = Platform.OS === "android" ? "android" : "ios";

/**
 * Theme root: resolves OS appearance into dark/light and applies the platform-matched CSS variables to the subtree.
 * `className` consumers read `vars()`, while imperative callers read `useThemeColors()`; both share the same generated palette.
 */
export function ThemeProvider({ children }: { readonly children: ReactNode }) {
  const scheme = useColorScheme();
  const theme = resolveTheme(scheme);
  return (
    <PlatformContext value={PLATFORM}>
      <ThemeContext value={theme}>
        <View
          testID="theme-root"
          className="flex-1 bg-surface-canvas"
          style={themeVarStyles[PLATFORM][theme]}
        >
          {children}
        </View>
      </ThemeContext>
    </PlatformContext>
  );
}

/** Exposes the current background color for native chrome (status bar / keyboard) to avoid mismatches with the page canvas. */
export function themeBackground(theme: ResolvedTheme): string {
  return paletteFor(theme, PLATFORM).surfaceCanvas;
}
