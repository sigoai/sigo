// Checkbox box -- purely visual: unchecked = transparent background + 1px `fg-subtle` border; checked = `--fill-primary` solid fill + checkmark.
// Unchecked border uses `fg-subtle` (not global `border`): in dark themes `border` vs bg is only ~1.1:1,
// making the box nearly invisible; text-3 meets WCAG 1.4.11 3:1 non-text contrast.
//
// No Pressable and no a11y: press handling and `accessibilityRole="checkbox"` belong on the outer row;
// nesting a pressable inside the primitive causes screen readers to announce the control twice.
import { View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../icon/Icon.tsx";

const SIZE_STYLES = {
  md: { box: "h-[18px] w-[18px] rounded-xs", icon: 12 },
  sm: { box: "h-[14px] w-[14px] rounded-xs", icon: 10 },
} as const;

export function Checkbox({
  checked,
  size = "md",
}: {
  readonly checked: boolean;
  readonly size?: "sm" | "md";
}) {
  const colors = useThemeColors();
  const { box, icon } = SIZE_STYLES[size];
  return (
    <View
      // Both states keep a 1px border; only border color and background toggle with checked state.
      className={`items-center justify-center border ${box} ${
        checked ? "border-fill-primary bg-fill-primary" : "border-fg-subtle"
      }`}
    >
      {checked && <Icon name="checkmark" size={icon} color={colors.fgOnPrimary} />}
    </View>
  );
}
