// The card at the bottom of a chat, with an agent or a Bot (IOSChat and IOSBotChat boards, decisions 0199 and 0220):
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
import { Icon } from "../../primitives/icon/Icon.tsx";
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

export function ChatBottomCard({
  jump,
  over,
  upper,
  problem = "",
  padding: given,
  onLayout,
  children,
}: {
  /** The way back to the end of the conversation. */
  readonly jump?: ReactNode;
  /** What stands above the card. */
  readonly over?: ReactNode;
  readonly upper: ReactNode;
  readonly problem?: string | undefined;
  /** The room under the card, for a page that already ends above the safe area. */
  readonly padding?: number | undefined;
  readonly onLayout?: ((event: LayoutChangeEvent) => void) | undefined;
  /** The message field. */
  readonly children?: ReactNode;
}) {
  const inset = useChatBottomInset();
  const { bottomCard } = useChatLook();
  const { overlay } = useElevations();
  const ios = useMobilePlatform() === "ios";
  return (
    <View className="bg-surface-grouped">
      {jump}
      <View
        className="w-full max-w-[744px] gap-[10px] self-center px-[16px] pt-[8px]"
        style={{ paddingBottom: given ?? inset.padding }}
      >
        {over}
        <View
          testID="chat-card"
          onLayout={onLayout}
          className={`bg-surface-card ${bottomCard} ${ios ? "border-[0.5px] border-line-glass" : ""}`}
          style={ios ? { boxShadow: overlay } : undefined}
        >
          {upper}
          {upper && children && <View className="mx-[18px] h-[0.5px] bg-line-hair" />}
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
  onPress,
}: {
  readonly unread?: number | undefined;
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
      <Pressable
        testID="chat-jump"
        accessibilityRole="button"
        accessibilityLabel={words || "Jump to latest"}
        onPress={onPress}
        className={`h-[44px] flex-row items-center justify-center gap-[8px] rounded-full bg-surface-modal active:opacity-70 ${words === "" ? "w-[44px]" : "px-[18px]"}`}
        style={{ boxShadow: overlay }}
      >
        {words !== "" && <Text className={`text-body text-fg ${strong}`}>{words}</Text>}
        <Icon accessible={false} name="arrow-down" size={14} color={colors.fg} />
      </Pressable>
    </Animated.View>
  );
}
