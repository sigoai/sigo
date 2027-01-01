// Who and where at the left of a detail bar (boards IOSChat, IOSTerminal, IOSBotChat; rule T7): the mark, the name, and
// its place under it. It stands in the bar beside the system's back button.
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import { useMobilePlatform } from "../../../platform/theme/themeState.ts";
import { useColumnWidth } from "../../foundation/columnWidth.ts";

/**
 * Room for the back button, one more button, and the edges of the bar. A name that is wider than what is left does not
 * end in dots: iOS takes it away and folds the other button into its own More button.
 */
const OTHER_BUTTONS = 160;
const BUTTON = 44;

export function PageTitle({
  mark,
  title,
  subtitle,
  onPress,
  buttons = 1,
  testID,
}: {
  /** The logo of the agent, 28 px, or the dots of the Bot, 32 px. */
  readonly mark: ReactNode;
  readonly title: string;
  readonly subtitle?: string | undefined;
  /** What a tap on the name opens, such as the other terminals beside this one. */
  readonly onPress?: (() => void) | undefined;
  /** How many buttons stand at the right end of the bar. */
  readonly buttons?: 1 | 2;
  readonly testID?: string;
}) {
  const android = useMobilePlatform() === "android";
  const width = useColumnWidth();
  const label = [title, subtitle].filter(Boolean).join(", ");
  return (
    <Pressable
      accessibilityRole={onPress ? "button" : "header"}
      accessibilityLabel={label}
      disabled={!onPress}
      className={`h-[44px] flex-row items-center active:opacity-60 ${android ? "gap-[12px]" : "gap-[10px]"}`}
      style={{ maxWidth: width - OTHER_BUTTONS - (buttons - 1) * BUTTON }}
      {...(onPress && { onPress })}
      {...(testID !== undefined && { testID })}
    >
      {mark}
      {/* The bar keeps its height at every text size, as the system bar does. */}
      <View className="shrink">
        <Text
          allowFontScaling={false}
          numberOfLines={1}
          className={
            android
              ? "text-[18px] font-medium leading-[24px] text-fg"
              : "text-[17px] font-semibold leading-[22px] text-fg"
          }
        >
          {title}
        </Text>
        {subtitle !== undefined && subtitle !== "" && (
          <Text
            allowFontScaling={false}
            numberOfLines={1}
            className="text-[13px] leading-[17px] text-fg-muted"
          >
            {subtitle}
          </Text>
        )}
      </View>
    </Pressable>
  );
}
