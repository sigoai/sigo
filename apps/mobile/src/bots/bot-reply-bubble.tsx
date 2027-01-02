// What a Bot says, on a light ground beside the owner's black one (IOSBotChat board, decision 0249).
import { WITHDRAWN_LEAD, withdrawnReason } from "@sigo/bots/contract";
import { Text, View } from "react-native";

import { BotReplyNote } from "../ui/index.ts";
import { ChatMarkdown } from "../ui/patterns/chat-thread/ChatMarkdown.tsx";
import { useChatLook } from "../ui/patterns/chat-thread/useChatLook.ts";

export function BotReplyBubble({
  text,
  streaming = false,
  fresh = 0,
}: {
  readonly text: string;
  readonly streaming?: boolean;
  /** How many code units at the end are not in full color yet. */
  readonly fresh?: number;
}) {
  return (
    <View className="max-w-[88%] self-start rounded-[22px] bg-surface-card-plain px-[16px] py-[10px]">
      <ChatMarkdown text={text} streaming={streaming} fresh={fresh} bubble />
    </View>
  );
}

/** Under an answer that the owner stopped (BotReply board, decision 0277). */
export function BotStoppedNote() {
  return <BotReplyNote testID="bot-turn-stopped" text="Stopped" />;
}

/**
 * An answer that does not count any more (BotReply board, decision 0277). It loses its ground and is struck through, as
 * plain text: nobody follows a link in it.
 */
export function BotWithdrawnReply({
  text,
  botName,
  onTryAgain,
}: {
  readonly text: string;
  readonly botName: string;
  /** Undefined once somebody did, and while its computer is away. */
  readonly onTryAgain: (() => void) | undefined;
}) {
  const { reading } = useChatLook();
  return (
    <View testID="bot-reply-withdrawn" className="gap-[8px]">
      <View className="max-w-[88%] self-start rounded-[22px] border border-line-control px-[16px] py-[10px]">
        <Text
          // A screen reader does not tell that words are struck through.
          accessibilityLabel={`${WITHDRAWN_LEAD} ${text}`}
          className={`text-fg-muted line-through ${reading}`}
        >
          {text}
        </Text>
      </View>
      <BotReplyNote
        testID="bot-withdrawn-note"
        lead={WITHDRAWN_LEAD}
        text={withdrawnReason(botName)}
        action={onTryAgain && { label: "Try again", run: onTryAgain }}
      />
    </View>
  );
}
