// The one line of text in the bar of a first page (PhoneTerminals, PhoneBots): what the page shows, and the way to show
// something else. Without `onPress` it is only the name of the page (IOSBotsList).
import { Pressable, Text, View } from "react-native";

import { useMobilePlatform } from "../../../platform/theme/themeState.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { useColumnWidth } from "../../foundation/columnWidth.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { Spinner } from "../../primitives/spinner/Spinner.tsx";

/** Room for the other side of the bar. */
const OTHER_SIDE = 120;

export function TitleSwitcher({
  title,
  accessibilityLabel = title,
  waits = false,
  updating = false,
  chevron = true,
  onPress,
  testID,
}: {
  readonly title: string;
  readonly accessibilityLabel?: string;
  /** Something that is not on the page needs the person. */
  readonly waits?: boolean;
  /** What the page shows is from the last time, and the newest is on its way. */
  readonly updating?: boolean;
  /** The menu button beside it already says that there is more to choose. */
  readonly chevron?: boolean;
  readonly onPress?: (() => void) | undefined;
  readonly testID: string;
}) {
  const colors = useThemeColors();
  const width = useColumnWidth();
  const android = useMobilePlatform() === "android";
  return (
    <Pressable
      testID={testID}
      accessibilityRole={onPress ? "button" : "header"}
      accessibilityLabel={accessibilityLabel}
      disabled={!onPress}
      {...(onPress && { onPress })}
      className={`${android ? "h-[48px]" : "h-[44px]"} flex-row items-center gap-[6px] active:opacity-60`}
      style={{ maxWidth: width - OTHER_SIDE }}
    >
      {/* The bar keeps its height at every text size, as the system bar does. */}
      <Text
        allowFontScaling={false}
        numberOfLines={1}
        className={`shrink leading-[24px] text-fg ${android ? "text-[22px] font-normal" : "text-[18px] font-semibold"}`}
      >
        {title}
      </Text>
      {onPress && chevron && (
        <Icon accessible={false} name="chevron-down" size={16} color={colors.fg} />
      )}
      {waits && (
        <View
          accessible={false}
          testID={`${testID}-waits`}
          className="h-[9px] w-[9px] rounded-full bg-status-attention"
        />
      )}
      {updating && (
        <View testID={`${testID}-updating`} className="ml-[4px] shrink-0 flex-row items-center">
          <View className="-ml-[3px] scale-[0.7]">
            <Spinner tone="neutral" />
          </View>
          <Text allowFontScaling={false} className="text-label text-fg-muted">
            Updating…
          </Text>
        </View>
      )}
    </Pressable>
  );
}
