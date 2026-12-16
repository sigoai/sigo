// Chat thread notices and floating affordances: landing skeleton footer, jump-to-latest, older pill, status notice.
import { ActivityIndicator, Text, View } from "react-native";
import Animated, { FadeIn, FadeOut, useAnimatedStyle } from "react-native-reanimated";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { motionDurations } from "../../foundation/motionTokens.ts";
import { Button } from "../../primitives/button/Button.tsx";
import { GlassBackdrop } from "../../primitives/glass-backdrop/GlassBackdrop.tsx";
import { GlassIconButton } from "../../primitives/glass-icon-button/GlassIconButton.tsx";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { Skeleton, SkeletonBlocks } from "../../primitives/skeleton/Skeleton.tsx";
import type { ChatSurfaceLayout } from "../chat/ChatSurface.tsx";

export type ChatStatus = "open" | "loading" | "notStarted" | "unavailable" | "error";

export const CHAT_THREAD_NOTICES: Record<
  Exclude<ChatStatus, "open" | "loading">,
  { readonly icon: IconName; readonly title: string; readonly detail: string }
> = {
  notStarted: {
    icon: "chatbubbles-outline",
    title: "No conversation yet",
    detail: "Messages you send here start one in this terminal.",
  },
  unavailable: {
    icon: "ban-outline",
    title: "Chat isn't available for this terminal",
    detail: "The terminal view still works.",
  },
  error: {
    icon: "warning-outline",
    title: "Couldn't load this conversation",
    detail: "Reading the transcript failed. The terminal is unaffected.",
  },
};

/** "Jump to latest" floats this far above the footer's top edge. */
const JUMP_OFFSET = 52;
const JUMP_IN = FadeIn.duration(motionDurations.jumpToLatest);
const JUMP_OUT = FadeOut.duration(motionDurations.jumpToLatest);

/** Room under the skeleton for the composer floating over it, following its height. */
function FooterSpace({ layout }: { readonly layout: ChatSurfaceLayout }) {
  const { footerOverlap } = layout;
  const style = useAnimatedStyle(() => ({ height: footerOverlap.value }));
  return <Animated.View style={style} />;
}

const SKELETON = [
  "w-[92%]",
  "w-[80%]",
  "w-[46%]",
  "w-[58%]",
  "w-[64%]",
  "w-[88%]",
  "w-[70%]",
] as const;

export function ChatLoading({ layout }: { readonly layout: ChatSurfaceLayout }) {
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel="Loading conversation"
      testID="chat-thread-loading"
      className="flex-1"
    >
      <SkeletonBlocks className="flex-1 justify-end gap-[14px] px-[16px]">
        <Skeleton className="h-[44px] w-[62%] self-end rounded-[18px]" />
        {SKELETON.map((width) => (
          <Skeleton key={width} className={`h-[12px] rounded-[6px] ${width}`} />
        ))}
        <FooterSpace layout={layout} />
      </SkeletonBlocks>
    </View>
  );
}

export function JumpToLatest({ onPress }: { readonly onPress: () => void }) {
  return (
    <Animated.View
      entering={JUMP_IN}
      exiting={JUMP_OUT}
      pointerEvents="box-none"
      className="absolute inset-x-0 items-center"
      style={{ top: -JUMP_OFFSET }}
    >
      <GlassIconButton
        name="chevron-down"
        accessibilityLabel="Jump to latest"
        onPress={onPress}
        testID="chat-thread-jump"
      />
    </Animated.View>
  );
}

export function OlderPill() {
  const colors = useThemeColors();
  return (
    <View className="absolute inset-x-0 top-[8px] items-center" pointerEvents="none">
      <View
        accessibilityRole="progressbar"
        accessibilityLabel="Loading earlier messages"
        className="h-[30px] flex-row items-center gap-[8px] overflow-hidden rounded-full border-[0.5px] border-line-glass px-[12px]"
      >
        <GlassBackdrop shape="capsule" />
        <ActivityIndicator size="small" color={colors.fgMuted} />
        <Text className="text-label text-fg-muted">Loading earlier messages</Text>
      </View>
    </View>
  );
}

export function StatusNotice({
  status,
  notice,
  detail,
  onRetry,
  onTerminal,
}: {
  readonly status: ChatStatus;
  readonly notice: (typeof CHAT_THREAD_NOTICES)[keyof typeof CHAT_THREAD_NOTICES];
  readonly detail: string | undefined;
  readonly onRetry: (() => void) | undefined;
  readonly onTerminal: () => void;
}) {
  const colors = useThemeColors();
  return (
    <View
      accessibilityRole="summary"
      testID="chat-thread-status"
      className="flex-1 items-center justify-center gap-[8px] px-[36px] pb-[24px]"
    >
      <View className="mb-[6px] h-[52px] w-[52px] items-center justify-center rounded-full bg-fill-faint">
        <Icon
          name={notice.icon}
          size={22}
          color={status === "error" ? colors.danger : colors.fgMuted}
        />
      </View>
      <Text accessibilityRole="header" className="text-center text-title font-semibold text-fg">
        {notice.title}
      </Text>
      <Text className="text-center text-body text-fg-muted">{detail ?? notice.detail}</Text>
      {status !== "notStarted" && (
        <View className="mt-[8px] flex-row gap-[8px]">
          {status === "error" && onRetry && (
            <Button variant="primary" size="large" onPress={onRetry} testID="chat-thread-retry">
              Try again
            </Button>
          )}
          <Button
            variant="secondary"
            size="large"
            onPress={onTerminal}
            testID="chat-thread-terminal"
          >
            Open in terminal
          </Button>
        </View>
      )}
    </View>
  );
}
