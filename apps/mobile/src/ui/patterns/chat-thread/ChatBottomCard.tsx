// The card at the bottom of a chat, with an agent or a Bot (IOSChat and IOSBotChat boards, decisions 0199 and 0225):
// one thing that needs the person, a hairline, and the message field.
import type { ReactNode } from "react";
import { Pressable, Text, View, type LayoutChangeEvent } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useElevations } from "../../../platform/theme/elevation.ts";
import { useMobilePlatform } from "../../../platform/theme/themeState.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { motionDurations } from "../../foundation/motionTokens.ts";
import { READING_COLUMN } from "../../foundation/readingColumn.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { Press } from "../../primitives/press/Press.tsx";
import { TabLight } from "../../primitives/tab-light/TabLight.tsx";
import { Unfold } from "./Unfold.tsx";
import { useChatLook } from "./useChatLook.ts";

const JUMP_IN = FadeIn.duration(motionDurations.jumpToLatest);
const JUMP_OUT = FadeOut.duration(motionDurations.jumpToLatest);
/** Space between the card and an open keyboard. */
export const KEYBOARD_GAP = 8;

/** The room under the card, and the part of it that goes behind an open keyboard. */
export function useChatBottomInset() {
  const padding = Math.max(useSafeAreaInsets().bottom, 12);
  return { padding, behindKeyboard: padding - KEYBOARD_GAP };
}

/** The edge and the shadow of a card that floats over the conversation. */
export function useFloatingCard() {
  const { overlay } = useElevations();
  return useMobilePlatform() === "ios"
    ? { edge: "border-[0.5px] border-line-glass", shadow: { boxShadow: overlay } }
    : { edge: "", shadow: undefined };
}

export function ChatBottomCard({
  jump,
  over,
  light = false,
  upper,
  upperId = upper ? "upper" : undefined,
  divider = true,
  problem = "",
  padding: given,
  onLayout,
  children,
}: {
  /** The way back to the end of the conversation. */
  readonly jump?: ReactNode;
  /** What stands above the card. */
  readonly over?: ReactNode;
  /** The light over the card, while it waits for the person (rule T19). Not together with `over`. */
  readonly light?: boolean | undefined;
  readonly upper: ReactNode;
  /** What `upper` is about: another one opens from the field, and none folds back into it. */
  readonly upperId?: string | undefined;
  /** The hairline over the message field; false where the blocks over it already part from it. */
  readonly divider?: boolean | undefined;
  readonly problem?: string | undefined;
  /** The room under the card, for a page that already ends above the safe area. */
  readonly padding?: number | undefined;
  readonly onLayout?: ((event: LayoutChangeEvent) => void) | undefined;
  /** The message field. */
  readonly children?: ReactNode;
}) {
  const inset = useChatBottomInset();
  const { bottomCard } = useChatLook();
  const { edge, shadow } = useFloatingCard();
  return (
    <View className="bg-surface-canvas">
      {jump}
      <View
        className={`${READING_COLUMN} gap-[10px] px-[20px] ${light ? "pt-[22px]" : "pt-[8px]"}`}
        style={{ paddingBottom: given ?? inset.padding }}
      >
        {over}
        <View
          testID="chat-card"
          onLayout={onLayout}
          className={`bg-surface-card ${bottomCard} ${edge}`}
          style={shadow}
        >
          {light && <TabLight />}
          <Unfold id={upperId}>{upper}</Unfold>
          {upper && children && divider && <View className="mx-[18px] h-[0.5px] bg-line-hair" />}
          {problem !== "" && (
            <Text
              accessibilityLiveRegion="polite"
              testID="chat-problem"
              className="px-[18px] pt-[12px] text-body text-danger"
            >
              {problem}
            </Text>
          )}
          {children}
        </View>
      </View>
    </View>
  );
}

/** While the person types, the question stays, whole; its options come back with the keyboard down. */
export function FoldedQuestion({ text }: { readonly text: string }) {
  const colors = useThemeColors();
  const { strong } = useChatLook();
  return (
    <Pressable
      testID="chat-folded-question"
      accessibilityRole="button"
      accessibilityLabel={`${text}. Show the options`}
      accessibilityState={{ expanded: false }}
      onPress={() => void KeyboardController.dismiss()}
      className="min-h-[50px] flex-row items-center gap-[12px] py-[14px] pl-[18px] pr-[16px] active:opacity-70"
    >
      <Text className={`flex-1 text-callout text-fg ${strong}`}>{text}</Text>
      <Icon accessible={false} name="chevron-up" size={14} color={colors.fgSubtle} />
    </Pressable>
  );
}

export function JumpToLatest({
  unread = 0,
  label = "Jump to latest",
  onPress,
}: {
  readonly unread?: number | undefined;
  readonly label?: string | undefined;
  readonly onPress: () => void;
}) {
  const colors = useThemeColors();
  const { overlay } = useElevations();
  const { strong } = useChatLook();
  const words = unread === 1 ? "1 new message" : unread > 1 ? `${unread} new messages` : "";
  return (
    <Animated.View
      entering={JUMP_IN}
      exiting={JUMP_OUT}
      pointerEvents="box-none"
      className="absolute inset-x-0 -top-[52px] items-center"
    >
      <Press
        testID="chat-jump"
        accessibilityRole="button"
        accessibilityLabel={words || label}
        onPress={onPress}
        className={`h-[44px] flex-row items-center justify-center gap-[8px] rounded-full bg-surface-modal ${words === "" ? "w-[44px]" : "px-[18px]"}`}
        style={{ boxShadow: overlay }}
      >
        {words !== "" && <Text className={`text-body text-fg ${strong}`}>{words}</Text>}
        <Icon accessible={false} name="arrow-down" size={14} color={colors.fg} />
      </Press>
    </Animated.View>
  );
}
