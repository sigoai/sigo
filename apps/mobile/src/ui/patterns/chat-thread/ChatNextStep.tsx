// What a finished turn or an answer leads to, above the bottom card (IOSChat `result`, `next`, `home`): two messages
// for a turn that changed files, else the next thing that waits, or the way back to Home (rule A11).
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { NEW_CARD_MS } from "../request-card/useChatAnswer.ts";
import { ChatCapsule } from "./ChatNote.tsx";
import { useAfter } from "./useAfter.ts";
import { useChatLook } from "./useChatLook.ts";

/** What else waits for the person. */
export interface ChatNext {
  readonly name: string;
  readonly question: string;
  readonly mark?: ReactNode;
  readonly onOpen: () => void;
}

/** The agent gets these words and nothing more (decision 0169). */
export function FinishedTurn({ onSay }: { readonly onSay: (words: string) => void }) {
  return (
    <View accessibilityLabel="Next step" testID="chat-finished" className="gap-[8px]">
      {(["Open a pull request", "Explain it to me"] as const).map((words, index) => (
        <ChatCapsule
          key={words}
          label={words}
          tone={index === 0 ? "primary" : "strong"}
          onPress={() => onSay(words)}
        />
      ))}
    </View>
  );
}

export function AfterAnswer({
  next,
  onHome,
}: {
  readonly next: ChatNext | undefined;
  readonly onHome: (() => void) | undefined;
}) {
  const colors = useThemeColors();
  const { radius, strong } = useChatLook();
  // It takes the place of the question, so a tap meant for an option must not open it (rule A6).
  const settled = useAfter(NEW_CARD_MS, next?.name ?? "home");
  if (!next)
    return onHome ? (
      <ChatCapsule label="Back to Home" tone="primary" onPress={() => settled && onHome()} />
    ) : null;
  return (
    <Pressable
      testID="chat-next"
      accessibilityRole="button"
      accessibilityLabel={`Next: ${next.name}, needs you. ${next.question}`}
      onPress={() => settled && next.onOpen()}
      className={`min-h-[66px] flex-row items-center gap-[14px] bg-surface-card px-[16px] py-[10px] active:opacity-70 ${radius}`}
    >
      {next.mark}
      <View className="min-w-0 flex-1">
        <View className="flex-row items-center gap-[8px]">
          <Text numberOfLines={1} className={`shrink text-title text-fg ${strong}`}>
            {`Next: ${next.name}`}
          </Text>
          <View className="h-[8px] w-[8px] rounded-full bg-status-attention" />
        </View>
        <Text numberOfLines={2} className="text-body text-fg-muted">
          {next.question}
        </Text>
      </View>
      <Icon accessible={false} name="chevron-forward" size={12} color={colors.fgSubtle} />
    </Pressable>
  );
}
