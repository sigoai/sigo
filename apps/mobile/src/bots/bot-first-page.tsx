// A new Bot's page before the first message (IOSBotChat `first`, decision 0225): what to do now, and three ideas.
import { BOT_IDEAS, type BotSummary } from "@sigo/bots/contract";
import { Pressable, Text, View } from "react-native";

import { BotAvatar } from "../ui/index.ts";
import { useChatLook } from "../ui/patterns/chat-thread/useChatLook.ts";

/**
 * `New conversation` before its first message (IOSBotChat `new`, decision 0238). Nothing is stored until the message is
 * sent, so leaving this page leaves nothing behind.
 */
export function BotNewConversationPage({ bot }: { readonly bot: Pick<BotSummary, "name"> }) {
  const { heavy } = useChatLook();
  return (
    <View
      testID="bot-new-conversation-page"
      className="w-full max-w-[720px] flex-1 justify-end gap-2 self-center px-5 pb-4"
    >
      <Text accessibilityRole="header" className={`text-display-sm text-fg ${heavy}`}>
        What is this one about?
      </Text>
      <Text className="text-title text-fg-muted">
        {`${bot.name} keeps it apart from your other conversations. It still knows its rules and what it remembers.`}
      </Text>
    </View>
  );
}

export function BotFirstPage({
  bot,
  onPick,
}: {
  readonly bot: Pick<BotSummary, "name" | "avatar">;
  /** Writes the idea into the message field, where it can still be changed. */
  readonly onPick: (idea: string) => void;
}) {
  const { heavy } = useChatLook();
  return (
    <View
      testID="bot-first-page"
      className="w-full max-w-[680px] flex-1 justify-end gap-2 self-center px-5 pb-4"
    >
      <BotAvatar seed={bot.avatar.seed} tone={bot.avatar.tone} size="lg" />
      <Text accessibilityRole="header" className={`mt-2 text-display-sm text-fg ${heavy}`}>
        {`What should ${bot.name} do?`}
      </Text>
      <Text className="text-title text-fg-muted">
        Tell it here. It works on its own and asks you when it needs a decision.
      </Text>
      <View accessibilityLabel="Ideas" className="mt-3 items-start gap-2">
        {BOT_IDEAS.map((idea, index) => (
          <Pressable
            key={idea}
            testID={`bot-idea-${index}`}
            accessibilityRole="button"
            onPress={() => onPick(idea)}
            className="min-h-[44px] justify-center rounded-full bg-fill-strong px-[18px] py-2.5 active:opacity-70"
          >
            <Text className="text-callout text-fg">{idea}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}
