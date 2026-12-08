// Single iOS icon entrypoint: expo-symbols SymbolView renders SF Symbols mapped from foundation/iconName.
// Android and tests resolve to Icon.tsx in the same directory.
import { SymbolView } from "expo-symbols";

import { ICON_SF_SYMBOLS } from "../../foundation/iconName.ts";
import type { IconProps } from "./iconProps.ts";

export function Icon({
  name,
  size,
  color,
  style,
  accessible,
  accessibilityLabel,
  testID,
}: IconProps) {
  return (
    <SymbolView
      name={ICON_SF_SYMBOLS[name]}
      size={size}
      tintColor={color}
      type="monochrome"
      style={style}
      accessible={accessible ?? accessibilityLabel !== undefined}
      accessibilityLabel={accessibilityLabel}
      testID={testID}
    />
  );
}
