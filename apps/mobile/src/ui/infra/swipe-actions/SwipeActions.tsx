// Base swipe-action row for lists: swiping left reveals equal-width right action buttons (icon + label, tone background);
// `leadingActions` mirrors this for swiping right. Pressing an action closes the row before invoking its callback.
// Swiping is only a shortcut: the same actions must remain reachable elsewhere so screen-reader users do not depend on gestures.
import type { ReactNode } from "react";
import { Pressable, Text } from "react-native";
import ReanimatedSwipeable, {
  type SwipeableMethods,
} from "react-native-gesture-handler/ReanimatedSwipeable";
import Animated, { useAnimatedStyle, type SharedValue } from "react-native-reanimated";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";

const ACTION_WIDTH = 75;

export interface SwipeAction<K extends string> {
  readonly key: K;
  readonly label: string;
  readonly icon: IconName;
  /**
   * `accent` = standard (brand accent background), `warning` = attention, `destructive` = destructive,
   * `neutral` = neutral gray background (e.g. "Mark read"), `primary` = primary fill background (e.g. "In 1 hour").
   */
  readonly tone: "accent" | "warning" | "destructive" | "neutral" | "primary";
  readonly onPress: () => void;
}

const TONES: Record<
  SwipeAction<string>["tone"],
  { bg: string; text: string; icon: "fgOnAccent" | "fgOnPrimary" | "fg" }
> = {
  accent: { bg: "bg-accent", text: "text-fg-on-accent", icon: "fgOnAccent" },
  warning: {
    bg: "bg-status-attention",
    text: "text-fg-on-primary",
    icon: "fgOnPrimary",
  },
  destructive: { bg: "bg-danger", text: "text-fg-on-primary", icon: "fgOnPrimary" },
  neutral: { bg: "bg-fill-regular", text: "text-fg", icon: "fg" },
  primary: { bg: "bg-fill-primary", text: "text-fg-on-primary", icon: "fgOnPrimary" },
};

const NO_ACTIONS: readonly never[] = [];

export function SwipeActions<K extends string>({
  actions,
  leadingActions = NO_ACTIONS,
  testID,
  surface,
  children,
}: {
  /** Revealed on swipe left (right-aligned, left to right; rightmost is farthest from finger, for destructive actions). */
  readonly actions: ReadonlyArray<SwipeAction<K>>;
  /** Revealed on swipe right (left-aligned, left to right). Omit to allow swipe left only. */
  readonly leadingActions?: ReadonlyArray<SwipeAction<K>>;
  /** Root gets `testID`, action buttons get `${testID}-${key}`. */
  readonly testID: string;
  /** Swipeable foreground covers unrevealed actions on the sidebar, and also uses the sidebar background between rows. */
  readonly surface?: "sidebar";
  readonly children: ReactNode;
}) {
  const colors = useThemeColors();
  return (
    <ReanimatedSwipeable
      testID={testID}
      {...(surface === "sidebar" && {
        childrenContainerStyle: { backgroundColor: colors.surfaceSidebar ?? colors.surfaceCanvas },
      })}
      friction={2}
      rightThreshold={ACTION_WIDTH / 2}
      leftThreshold={ACTION_WIDTH / 2}
      overshootRight={false}
      overshootLeft={false}
      {...(actions.length === 0
        ? {}
        : {
            renderRightActions: (progress, _translation, swipeable) => (
              <ActionPanel
                actions={actions}
                progress={progress}
                swipeable={swipeable}
                testID={testID}
              />
            ),
          })}
      {...(leadingActions.length === 0
        ? {}
        : {
            renderLeftActions: (progress, _translation, swipeable) => (
              <ActionPanel
                actions={leadingActions}
                progress={progress}
                swipeable={swipeable}
                testID={testID}
              />
            ),
          })}
    >
      {children}
    </ReanimatedSwipeable>
  );
}

function ActionPanel<K extends string>({
  actions,
  progress,
  swipeable,
  testID,
}: {
  readonly actions: ReadonlyArray<SwipeAction<K>>;
  readonly progress: SharedValue<number>;
  readonly swipeable: SwipeableMethods;
  readonly testID: string;
}) {
  const colors = useThemeColors();
  const reveal = useAnimatedStyle(() => ({
    opacity: Math.min(1, Math.max(0, progress.value)),
  }));
  return (
    <Animated.View className="flex-row" style={[reveal, { width: ACTION_WIDTH * actions.length }]}>
      {actions.map((action) => (
        <Pressable
          key={action.key}
          testID={`${testID}-${action.key}`}
          accessibilityRole="button"
          accessibilityLabel={action.label}
          className={`flex-1 items-center justify-center gap-[4px] ${TONES[action.tone].bg}`}
          onPress={() => {
            swipeable.close();
            action.onPress();
          }}
        >
          <Icon name={action.icon} size={20} color={colors[TONES[action.tone].icon]} />
          <Text className={`text-label font-semibold ${TONES[action.tone].text}`}>
            {action.label}
          </Text>
        </Pressable>
      ))}
    </Animated.View>
  );
}
