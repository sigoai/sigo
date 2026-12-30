// Bot chat before there is anything to read (IOSBotChat loading / loadingSlow): the page is already in place, only the messages are missing.
import type { BotConversationFailure } from "@sigo/bots/headless";
import { useState } from "react";
import { Text, View } from "react-native";
import Animated, { FadeOut } from "react-native-reanimated";

import { motionDurations } from "../ui/foundation/motionTokens.ts";
import { Button } from "../ui/index.ts";
import { ChatBones } from "../ui/patterns/chat-thread/ChatEmpty.tsx";
import { SKELETON_AFTER_MS, useAfter } from "../ui/patterns/chat-thread/useAfter.ts";

/** After this long, the shape alone no longer explains the wait. */
const SLOW_AFTER_MS = 8_000;
const FADE_OUT = FadeOut.duration(motionDurations.fade);

export function BotChatLoading({
  waitingFor,
  onRetry,
}: {
  readonly waitingFor: string;
  readonly onRetry: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const visible = useAfter(SKELETON_AFTER_MS, "loading");
  const slow = useAfter(SLOW_AFTER_MS, `loading:${attempt}`);
  if (slow)
    return (
      <View testID="bot-chat-loading-slow" className="flex-1 justify-end gap-2 px-[28px] pb-6">
        <Text accessibilityRole="header" className="text-display-sm font-bold text-fg">
          This is taking longer than usual
        </Text>
        <Text accessibilityLiveRegion="polite" className="mb-4 text-title text-fg-muted">
          {`Waiting for ${waitingFor} to answer.`}
        </Text>
        <Button
          variant="primary"
          testID="bot-chat-loading-retry"
          onPress={() => {
            setAttempt((count) => count + 1);
            onRetry();
          }}
        >
          Try again
        </Button>
      </View>
    );
  return (
    <Animated.View
      exiting={FADE_OUT}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Loading the conversation"
      testID="bot-chat-loading"
      className="flex-1"
    >
      {visible && <ChatBones />}
    </Animated.View>
  );
}

/** The page when the conversation cannot be read. */
export function BotChatFailure({
  failure,
  onRetry,
}: {
  readonly failure: BotConversationFailure;
  readonly onRetry: () => void;
}) {
  return (
    <View className="flex-1 items-center justify-center gap-3 bg-surface-canvas p-6">
      <Text accessibilityRole="header" className="text-center text-title font-semibold text-fg">
        {failure.title}
      </Text>
      <Text className="text-center text-body text-fg-muted">{failure.description}</Text>
      {failure.retryable && (
        <Button size="small" variant="secondary" onPress={onRetry}>
          Try again
        </Button>
      )}
    </View>
  );
}
