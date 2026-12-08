import { WEB } from "./primitives.ts";

/**
 * Brand mark color = Desk / Web value of semantic `accent` (indigo).
 * Literal export for contexts without CSS variables, such as non-macOS desktop tray icons (main process).
 */
export const BRAND_ACCENT: { readonly light: string; readonly dark: string } = {
  light: WEB.light.accent,
  dark: WEB.dark.accent,
};

export const BRAND_ACCENT_USAGE =
  "Brand mark outside the renderer (desktop tray icon outside macOS). UI code uses the accent token." as const;
