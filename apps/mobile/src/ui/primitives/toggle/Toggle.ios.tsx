// Toggle switch (iOS): native UIKit UISwitch (Liquid Glass 63x28 capsule on iOS 26+, haptics, drag-to-toggle).
// Android and tests resolve to `Toggle.tsx`.
import { Switch } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import type { ToggleProps } from "./Toggle.tsx";

export type { ToggleProps };

export function Toggle({ on, onChange, accessibilityLabel, disabled, testID }: ToggleProps) {
  const colors = useThemeColors();
  return (
    <Switch
      {...(testID === undefined ? {} : { testID })}
      value={on}
      onValueChange={onChange}
      disabled={disabled === true}
      trackColor={{ false: colors.fillSwitchOff, true: colors.fillSwitchOn }}
      ios_backgroundColor={colors.fillSwitchOff}
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: on, disabled: disabled === true }}
    />
  );
}
