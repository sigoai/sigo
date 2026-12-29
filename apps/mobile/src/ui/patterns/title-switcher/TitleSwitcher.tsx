// The one line of text in the bar of a first page (PhoneTerminals, PhoneBots): what the page shows, and the way to show
// something else.
import { Pressable, Text, View, useWindowDimensions } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";

/** Room for the other side of the bar. */
const OTHER_SIDE = 120;

export function TitleSwitcher({
  title,
  accessibilityLabel,
  waits = false,
  onPress,
  testID,
}: {
  readonly title: string;
  readonly accessibilityLabel: string;
  /** Something that is not on the page needs the person. */
  readonly waits?: boolean;
  readonly onPress: () => void;
  readonly testID: string;
}) {
  const colors = useThemeColors();
  const { width } = useWindowDimensions();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      className="h-[44px] flex-row items-center gap-[6px] active:opacity-60"
      style={{ maxWidth: width - OTHER_SIDE }}
    >
      {/* The bar keeps its height at every text size, as the system bar does. */}
      <Text
        allowFontScaling={false}
        numberOfLines={1}
        className="shrink text-[18px] font-semibold leading-[24px] text-fg"
      >
        {title}
      </Text>
      <Icon accessible={false} name="chevron-down" size={16} color={colors.fg} />
      {waits && (
        <View
          accessible={false}
          testID={`${testID}-waits`}
          className="h-[9px] w-[9px] rounded-full bg-status-attention"
        />
      )}
    </Pressable>
  );
}
