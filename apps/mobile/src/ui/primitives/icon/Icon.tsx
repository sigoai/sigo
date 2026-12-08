// Single icon entrypoint (Android): renders Ionicons. Only accepts keys from the foundation/iconName map.
// iOS resolves Icon.ios.tsx (SF Symbols) via Metro platform suffix.
import { Ionicons } from "@expo/vector-icons";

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
    <Ionicons
      name={name}
      size={size}
      color={color}
      style={style}
      accessible={accessible ?? accessibilityLabel !== undefined}
      accessibilityLabel={accessibilityLabel}
      testID={testID}
    />
  );
}
