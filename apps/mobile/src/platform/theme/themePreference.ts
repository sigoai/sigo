/** Rendered theme for mobile. Sigo defaults to the dark workbench and follows OS light mode when active. */
export type ResolvedTheme = "dark" | "light";

/**
 * OS appearance -> rendered theme. Falls back to dark when RN `useColorScheme()` returns null
 * (native module unmounted or first frame), matching the existing Sigo workbench and avoiding a white flash.
 */
export function resolveTheme(scheme: "dark" | "light" | null | undefined): ResolvedTheme {
  return scheme === "light" ? "light" : "dark";
}
