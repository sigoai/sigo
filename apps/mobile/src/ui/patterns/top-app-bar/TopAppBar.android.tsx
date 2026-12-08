// Android top app bar (AndroidInbox board): Material 3 small top app bar, 64dp height, title-lg (M3 titleLarge 22/28, 400 weight),
// 16dp horizontal padding; 48dp back icon on the left when navigating back, and 48dp icon buttons on the right. iOS uses large titles and skips this component.
import { Pressable, Text, View } from "react-native";

import { androidMetrics } from "../../../platform/theme/shape.generated.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import type { HeaderAction } from "../filter-header/filterHeaderProps.ts";

const BAR_HEIGHT = androidMetrics["top-app-bar-height"];
const ICON_BUTTON = 48;
const NO_ACTIONS: readonly HeaderAction[] = [];

function BarIcon({
  icon,
  accessibilityLabel,
  onPress,
  testID,
}: {
  icon: IconName;
  accessibilityLabel: string;
  onPress: () => void;
  testID?: string | undefined;
}) {
  const colors = useThemeColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      {...(testID !== undefined && { testID })}
      style={{ width: ICON_BUTTON, height: ICON_BUTTON }}
      className="items-center justify-center rounded-full active:bg-fill-regular"
    >
      <Icon accessible={false} name={icon} size={22} color={colors.fgMuted} />
    </Pressable>
  );
}

export function TopAppBar({
  title,
  onBack,
  actions = NO_ACTIONS,
}: {
  title: string;
  /** Leading back handler (for subpages). */
  onBack?: () => void;
  actions?: readonly HeaderAction[];
}) {
  return (
    <View
      style={{ height: BAR_HEIGHT }}
      className={`flex-row items-center gap-1 ${onBack ? "pl-1" : "pl-4"} ${actions.length ? "pr-1" : "pr-4"}`}
    >
      {onBack && <BarIcon icon="arrow-back" accessibilityLabel="Back" onPress={onBack} />}
      <Text
        accessibilityRole="header"
        numberOfLines={1}
        className="flex-1 text-title-lg font-normal text-fg"
      >
        {title}
      </Text>
      {actions.map(({ icon, accessibilityLabel, onPress, testID }) => (
        <BarIcon
          key={accessibilityLabel}
          icon={icon}
          accessibilityLabel={accessibilityLabel}
          onPress={onPress}
          testID={testID}
        />
      ))}
    </View>
  );
}
