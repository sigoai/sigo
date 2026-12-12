import type { AppearancePreference } from "../../storage/preferences-storage.ts";

/** Rendered theme for mobile. Sigo defaults to the dark workbench and follows OS light mode when active. */
export type ResolvedTheme = "dark" | "light";

/**
 * Resolves the active rendered theme from OS appearance and the device-local preference.
 * Falls back to dark when RN `useColorScheme()` returns null (native module unmounted or first frame),
 * matching the existing Sigo workbench and avoiding a white flash.
 */
export function resolveTheme(
  scheme: "dark" | "light" | null | undefined,
  preference: AppearancePreference = "system",
): ResolvedTheme {
  if (preference !== "system") return preference;
  return scheme === "light" ? "light" : "dark";
}

/** Value passed to RN `Appearance.setColorScheme` so native chrome (sheets, bars, menus, keyboard) matches the preference. */
export function nativeColorSchemeFor(
  preference: AppearancePreference,
): "dark" | "light" | "unspecified" {
  return preference === "system" ? "unspecified" : preference;
}
