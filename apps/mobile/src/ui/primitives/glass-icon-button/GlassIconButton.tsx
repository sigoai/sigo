// Glass circle button (Android / iOS < 26 fallback): solid circular icon button matching the iOS 26 glass variant structure.
// iOS 26+ resolves the system glass button from `GlassIconButton.ios.tsx` via Metro.
import { Pressable } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { hitSlopFor } from "../../foundation/hitTarget.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { capsule } from "../../foundation/radius.ts";
import { Icon } from "../icon/Icon.tsx";

interface GlassIconButtonProps {
  readonly name: IconName;
  readonly accessibilityLabel: string;
  readonly onPress?: (() => void) | undefined;
  readonly variant?: "glass" | "prominent";
  readonly disabled?: boolean;
  readonly testID?: string | undefined;
}

/** Circular button matching the iOS 26 system bar button visual height (44). */
const SIZE = 44;

export function GlassIconButton({
  name,
  accessibilityLabel,
  onPress,
  variant = "glass",
  disabled = false,
  testID,
}: GlassIconButtonProps) {
  const colors = useThemeColors();
  const prominent = variant === "prominent" && !disabled;
  const iconColor = disabled ? colors.fgDisabled : prominent ? colors.fgOnPrimary : colors.fg;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={disabled ? { disabled: true } : undefined}
      disabled={disabled}
      onPress={onPress}
      hitSlop={hitSlopFor(SIZE)}
      className={`items-center justify-center ${prominent ? "bg-fill-primary" : "bg-fill-strong"} active:opacity-75`}
      style={{ width: SIZE, height: SIZE, borderRadius: capsule(SIZE) }}
    >
      <Icon name={name} size={18} color={iconColor} />
    </Pressable>
  );
}
