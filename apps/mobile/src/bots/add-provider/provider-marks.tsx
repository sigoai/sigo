import { PROVIDER_MARK_GLYPHS, type AddProviderMarkId } from "@sigo/model-access/headless";
import { StyleSheet, View } from "react-native";
import Svg, { Path } from "react-native-svg";

import { useThemeColors } from "../../platform/theme/useThemeColors.ts";

export interface ProviderMarkTileProps {
  readonly markId: AddProviderMarkId;
  readonly label: string;
  readonly size?: "sm" | "default" | "lg";
  /** Mark as decorative when adjacent text inside the same interactive control already names the provider. */
  readonly decorative?: boolean;
}

const GLYPH_SIZE = {
  sm: 16,
  default: 17,
  lg: 28,
} as const;

export interface ProviderMarkIconProps {
  readonly markId: AddProviderMarkId;
  readonly size?: number;
  readonly color?: string;
}

/** Bare monochrome provider glyph (used inside compact quick-pick chips on `IOSModels`). */
export function ProviderMarkIcon({ markId, size = 14, color }: ProviderMarkIconProps) {
  const colors = useThemeColors();
  const glyph = PROVIDER_MARK_GLYPHS[markId];
  return (
    <Svg width={size} height={size} viewBox={glyph.viewBox}>
      <Path fillRule="evenodd" d={glyph.path} fill={color ?? colors.fg} />
    </Svg>
  );
}

/** Monochrome provider mark on a neutral surface tile (Decision 0132). Never carries status or brand color. */
export function ProviderMarkTile({
  markId,
  label,
  size = "default",
  decorative = false,
}: ProviderMarkTileProps) {
  const colors = useThemeColors();
  const glyph = PROVIDER_MARK_GLYPHS[markId];
  const glyphSize = GLYPH_SIZE[size];
  const tileStyle = size === "lg" ? styles.tileLg : size === "sm" ? styles.tileSm : styles.tile;
  const tileBg = size === "lg" ? "bg-surface-card" : "bg-fill-key";

  return (
    <View
      accessible={!decorative}
      accessibilityRole={decorative ? undefined : "image"}
      accessibilityLabel={decorative ? undefined : label}
      className={`items-center justify-center ${tileBg}`}
      style={tileStyle}
    >
      <Svg width={glyphSize} height={glyphSize} viewBox={glyph.viewBox}>
        <Path fillRule="evenodd" d={glyph.path} fill={colors.fg} />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  tileSm: {
    width: 30,
    height: 30,
    borderRadius: 8,
    flexShrink: 0,
  },
  tile: {
    width: 34,
    height: 34,
    borderRadius: 9,
    flexShrink: 0,
  },
  tileLg: {
    width: 60,
    height: 60,
    borderRadius: 16,
    flexShrink: 0,
  },
});
