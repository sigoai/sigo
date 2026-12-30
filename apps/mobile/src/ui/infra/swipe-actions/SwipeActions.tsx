// Base swipe-action row for lists: swiping left reveals equal-width right action buttons (icon + label, tone background);
// `leadingActions` mirrors this for swiping right. Pressing an action closes the row before invoking its callback.
// Swiping is only a shortcut: the same actions must remain reachable elsewhere so screen-reader users do not depend on gestures.
import { useState, type ReactNode } from "react";
import { Pressable, Text } from "react-native";
import ReanimatedSwipeable, {
  type SwipeableMethods,
} from "react-native-gesture-handler/ReanimatedSwipeable";
import Animated, { useAnimatedStyle, type SharedValue } from "react-native-reanimated";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { useSideMenuHold } from "../side-menu/sideMenuHold.ts";

const ACTION_WIDTH = 75;
/** Words without an icon need more room for two short lines. */
const WORDS_WIDTH = 88;
/** Farther than any finger: a row with nothing on its left leaves the swipe to the right to the page. */
const NEVER = 10_000;
const STARTS_AT = 10;

export interface SwipeAction<K extends string> {
  readonly key: K;
  readonly label: string;
  /** Left out on the first page of the phone (PhoneTerminals), where the words say it. */
  readonly icon?: IconName;
  /**
   * `accent` = standard (brand accent background), `warning` = attention, `destructive` = destructive,
   * `neutral` = neutral gray background (e.g. "Mark read"), `primary` = primary fill background (e.g. "In 1 hour"),
   * `strong` = the first of two gray ones side by side.
   */
  readonly tone: "accent" | "warning" | "destructive" | "neutral" | "primary" | "strong";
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
  strong: { bg: "bg-fill-strong", text: "text-fg", icon: "fg" },
};

const NO_ACTIONS: readonly never[] = [];

function actionWidth(actions: ReadonlyArray<SwipeAction<string>>): number {
  return actions.every(({ icon }) => icon === undefined) ? WORDS_WIDTH : ACTION_WIDTH;
}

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
  const [aside, setAside] = useState(false);
  const hold = useSideMenuHold();
  const move = (next: boolean) => {
    setAside(next);
    hold(next);
  };
  return (
    <ReanimatedSwipeable
      // A row that is open when its actions go away would stay aside, with nothing left to close it.
      key={actions.length + leadingActions.length > 0 ? "swipes" : "still"}
      testID={testID}
      {...(surface === "sidebar" && {
        childrenContainerStyle: { backgroundColor: colors.surfaceSidebar ?? colors.surfaceCanvas },
      })}
      friction={2}
      dragOffsetFromLeft={aside || leadingActions.length > 0 ? STARTS_AT : NEVER}
      onSwipeableWillOpen={() => move(true)}
      onSwipeableWillClose={() => move(false)}
      rightThreshold={actionWidth(actions) / 2}
      leftThreshold={actionWidth(leadingActions) / 2}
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
    <Animated.View
      className="flex-row"
      style={[reveal, { width: actionWidth(actions) * actions.length }]}
    >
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
          {action.icon && (
            <Icon name={action.icon} size={20} color={colors[TONES[action.tone].icon]} />
          )}
          <Text
            className={`text-center text-label ${action.icon ? "font-semibold" : "px-[8px] font-medium"} ${TONES[action.tone].text}`}
          >
            {action.label}
          </Text>
        </Pressable>
      ))}
    </Animated.View>
  );
}
