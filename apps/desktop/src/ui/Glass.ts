import { ELEVATION } from "@sigo/design-tokens";
import { colorScheme, platform, type ViewStyle } from "nsh";

import { themeColor } from "./theme-color.ts";

/** What this Mac draws behind a floating surface: Liquid Glass, or the plain fill it always had. */
export type FloatingMaterial = "liquid" | "opaque";

const FIRST_MACOS_WITH_GLASS = 26;

export function floatingMaterial(os: string, version: string): FloatingMaterial {
  return os === "macos" && Number.parseInt(version, 10) >= FIRST_MACOS_WITH_GLASS
    ? "liquid"
    : "opaque";
}

const MATERIAL = floatingMaterial(platform.os, platform.version);

/**
 * Classes of a small surface that floats over content (decision 0261). `opaque` is its fill,
 * border and shadow where there is no glass: a fill or a border over glass turns it into a slab.
 */
export function glassClass(opaque: string, material = MATERIAL): string {
  return material === "liquid" ? "glass" : opaque;
}

/**
 * The tint and the edge that go with `glassClass`. NSH takes no theme variable as a tint, so this
 * follows the appearance itself: read it inside the JSX binding.
 */
export function glassStyle(material = MATERIAL): ViewStyle {
  if (material !== "liquid") return {};
  const scheme = colorScheme();
  return {
    glassTintColor: themeColor("surface-glass-tint", scheme),
    boxShadow: ELEVATION.floating[`web-${scheme}`],
  };
}
