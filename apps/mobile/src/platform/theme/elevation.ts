import { generatedElevations, type GeneratedElevations } from "./elevation.generated.ts";
import { useMobilePlatform, useResolvedTheme } from "./themeState.ts";

/** Single entry point for RN `boxShadow` strings: returns elevations for the current platform and theme. */
export function useElevations(): GeneratedElevations {
  return generatedElevations[useMobilePlatform()][useResolvedTheme()];
}
