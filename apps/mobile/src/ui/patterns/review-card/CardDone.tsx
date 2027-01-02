import { Text, View } from "react-native";
import Animated from "react-native-reanimated";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { motionDurations, motionEasings } from "../../foundation/motionTokens.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { useChatLook } from "../chat-thread/useChatLook.ts";

const TICK = {
  animationName: {
    from: { opacity: 0, transform: [{ scale: 0.6 }] },
    to: { opacity: 1, transform: [{ scale: 1 }] },
  },
  animationDuration: motionDurations.words,
  animationTimingFunction: motionEasings.settle,
} as const;

/** In the place of the button that was pressed, once the computer has the answer. */
export function CardDone({ children }: { readonly children: string }) {
  const colors = useThemeColors();
  const { strong, tap } = useChatLook();
  return (
    <View
      testID="card-done"
      accessibilityLiveRegion="polite"
      className={`mt-3 flex-row items-center justify-center gap-2 rounded-full bg-fill-primary px-[20px] py-[8px] ${tap}`}
    >
      <Animated.View style={TICK}>
        <Icon accessible={false} name="checkmark" size={18} color={colors.fgOnPrimary} />
      </Animated.View>
      <Text className={`text-title text-fg-on-primary ${strong}`}>{children}</Text>
    </View>
  );
}
