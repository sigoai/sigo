// Chat without messages to show (IOSChat): the shape of a conversation while it loads, the first page of a new one,
// and one sentence where there is nothing to read.
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";

import { READING_COLUMN } from "../../foundation/readingColumn.ts";
import { Skeleton, SkeletonBlocks } from "../../primitives/skeleton/Skeleton.tsx";
import type { ChatSurfaceLayout } from "../chat/ChatSurface.tsx";
import { useAfter } from "./useAfter.ts";
import { useChatLook } from "./useChatLook.ts";

/** Faster than this, a skeleton would only flash. */
export const SKELETON_AFTER_MS = 300;

const BONES = ["w-[92%]", "w-[84%]", "w-[48%]", "w-[56%]", "w-[90%]", "w-[70%]"] as const;

/** Words for a message to start from; a tap puts them in the field. */
const IDEAS = [
  "Fix the failing check",
  "Explain this repo to me",
  "Write a test for my last change",
] as const;

/** Room for the card that floats over the end, following its height. */
export function CardSpace({ layout }: { readonly layout: ChatSurfaceLayout }) {
  const { footerOverlap } = layout;
  const style = useAnimatedStyle(() => ({ height: footerOverlap.value }));
  return <Animated.View style={style} />;
}

/** The shape of a conversation, resting on the message box. */
export function ChatBones({ children }: { readonly children?: ReactNode }) {
  return (
    <SkeletonBlocks
      className={`${READING_COLUMN} flex-1 justify-end gap-[14px] px-[20px] pb-[14px]`}
    >
      <Skeleton className="h-[62px] w-[66%] self-end rounded-[20px]" />
      {BONES.map((width) => (
        <Skeleton key={width} className={`h-[14px] rounded-[7px] ${width}`} />
      ))}
      {children}
    </SkeletonBlocks>
  );
}

export function ChatLoading({ layout }: { readonly layout: ChatSurfaceLayout }) {
  const slow = useAfter(SKELETON_AFTER_MS, "loading");
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Loading the conversation"
      testID="chat-loading"
      className="flex-1"
    >
      {slow && (
        <ChatBones>
          <CardSpace layout={layout} />
        </ChatBones>
      )}
    </View>
  );
}

/** One title and one sentence, right above the card. */
export function ChatPage({
  layout,
  title,
  text,
  onIdea,
}: {
  readonly layout: ChatSurfaceLayout;
  readonly title?: string | undefined;
  readonly text: string;
  readonly onIdea?: ((words: string) => void) | undefined;
}) {
  const { heavy } = useChatLook();
  return (
    <View testID="chat-page" className={`${READING_COLUMN} flex-1 justify-end gap-[8px] px-[20px]`}>
      {title !== undefined && (
        <Text accessibilityRole="header" className={`text-display-sm text-fg ${heavy}`}>
          {title}
        </Text>
      )}
      <Text className="text-title leading-[24px] text-fg-muted">{text}</Text>
      {onIdea && (
        <View accessibilityLabel="Ideas" className="mt-[12px] items-start gap-[8px]">
          {IDEAS.map((idea) => (
            <Pressable
              key={idea}
              accessibilityRole="button"
              onPress={() => onIdea(idea)}
              className="min-h-[44px] justify-center rounded-full bg-fill-strong px-[18px] py-[10px] active:opacity-70"
            >
              <Text className="text-callout text-fg">{idea}</Text>
            </Pressable>
          ))}
        </View>
      )}
      <View className="h-[16px]" />
      <CardSpace layout={layout} />
    </View>
  );
}
