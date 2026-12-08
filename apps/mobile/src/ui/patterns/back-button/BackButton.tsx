// Unified back button across the app (for non-header placements such as "back to previous step" in multi-step sheets).
// iOS 26+ uses the system glass circle; older iOS / Android falls back to a 36x36 borderless circular arrow button (hitSlop expanded to 44).
import { Platform } from "react-native";

import { supportsLiquidGlass } from "../../foundation/liquidGlass.ts";
import { GlassIconButton } from "../../primitives/glass-icon-button/GlassIconButton.tsx";
import { IconButton } from "../../primitives/icon-button/IconButton.tsx";

interface BackButtonProps {
  onPress?: (() => void) | undefined;
  testID?: string | undefined;
}

export function BackButton({ onPress, testID }: BackButtonProps) {
  if (supportsLiquidGlass(Platform))
    return (
      <GlassIconButton
        name="arrow-back"
        accessibilityLabel="Back"
        onPress={onPress}
        testID={testID}
      />
    );
  return (
    <IconButton
      name="arrow-back"
      tone="strong"
      size={36}
      accessibilityLabel="Back"
      onPress={onPress}
      testID={testID}
    />
  );
}
