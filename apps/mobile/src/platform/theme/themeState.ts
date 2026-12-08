import { createContext, use } from "react";

import type { ResolvedTheme } from "./themePreference.ts";

/** Palettes and type ramps are generated per platform (the platform dimension of token modes). */
export type MobilePlatform = "ios" | "android";

/**
 * Published state for the active rendered theme. Defaults to dark = Sigo workbench; `ThemeProvider` overrides it from OS appearance.
 * Intentionally has no persistence or selector UI: the app currently has no theme setting, so minimal state suffices.
 */
export const ThemeContext = createContext<ResolvedTheme>("dark");

/** Active platform; `ThemeProvider` overrides this from `Platform.OS`. Components read from the palette instead of branching on platform. */
export const PlatformContext = createContext<MobilePlatform>("ios");

export function useResolvedTheme(): ResolvedTheme {
  return use(ThemeContext);
}

export function useMobilePlatform(): MobilePlatform {
  return use(PlatformContext);
}
