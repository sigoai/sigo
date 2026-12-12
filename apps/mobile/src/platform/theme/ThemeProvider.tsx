import { useStore } from "@sigo/state/react";
import { useEffect, type ReactNode } from "react";
import { Appearance, Platform, useColorScheme, View } from "react-native";

import { appearancePreferenceStore } from "../../storage/preferences-storage.ts";
import { paletteFor } from "./palette.ts";
import { nativeColorSchemeFor, resolveTheme, type ResolvedTheme } from "./themePreference.ts";
import { PlatformContext, ThemeContext, type MobilePlatform } from "./themeState.ts";
import { themeVarStyles } from "./themeVarStyles.ts";

/** Platform for the current process: selects the ios or android palette and type ramp. */
const PLATFORM: MobilePlatform = Platform.OS === "android" ? "android" : "ios";

/**
 * Theme root: resolves the device-local appearance preference and OS appearance into dark/light,
 * syncs native UIKit/Android chrome via `Appearance.setColorScheme`, and applies platform-matched CSS variables.
 * `className` consumers read `vars()`, while imperative callers read `useThemeColors()`; both share the same generated palette.
 */
export function ThemeProvider({
  children,
  ignorePreference = false,
}: {
  readonly children: ReactNode;
  /** Used by dev Gallery / capture screens that drive `Appearance.setColorScheme` directly. */
  readonly ignorePreference?: boolean;
}) {
  const scheme = useColorScheme();
  const savedPreference = useStore(appearancePreferenceStore, (value) => value);
  const preference = ignorePreference ? "system" : savedPreference;

  useEffect(() => {
    if (ignorePreference) return;
    Appearance.setColorScheme(nativeColorSchemeFor(preference));
  }, [ignorePreference, preference]);

  const theme = resolveTheme(scheme, preference);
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
