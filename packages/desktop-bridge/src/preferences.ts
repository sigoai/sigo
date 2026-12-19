import {
  DensityPreference,
  ThemePreference,
} from "./gen/sigo/desktop_bridge/v1/desktop_bridge_pb.ts";
import type { DesktopBridgeDensity, DesktopBridgeTheme } from "./types.ts";

export function toProtoTheme(theme: DesktopBridgeTheme | undefined): ThemePreference {
  switch (theme) {
    case "system":
      return ThemePreference.SYSTEM;
    case "dark":
      return ThemePreference.DARK;
    case "light":
      return ThemePreference.LIGHT;
    default:
      return ThemePreference.UNSPECIFIED;
  }
}

export function fromProtoTheme(theme: ThemePreference): DesktopBridgeTheme {
  switch (theme) {
    case ThemePreference.DARK:
      return "dark";
    case ThemePreference.LIGHT:
      return "light";
    default:
      return "system";
  }
}

export function toProtoDensity(density: DesktopBridgeDensity | undefined): DensityPreference {
  switch (density) {
    case "comfortable":
      return DensityPreference.COMFORTABLE;
    case "compact":
      return DensityPreference.COMPACT;
    default:
      return DensityPreference.UNSPECIFIED;
  }
}

export function fromProtoDensity(density: DensityPreference): DesktopBridgeDensity {
  return density === DensityPreference.COMPACT ? "compact" : "comfortable";
}
