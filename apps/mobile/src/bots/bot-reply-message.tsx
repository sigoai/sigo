import {
  isStoppedReply,
  withdrawnCard,
  withdrawnText,
  type BotConversationItem,
  type BotDecisionCardView,
  type UnansweredCard,
} from "@sigo/bots/contract";
import { View } from "react-native";

import { BotAttachments, BotSkippedAttachments } from "./bot-attachments.tsx";
import { BotReplyBubble, BotStoppedNote, BotWithdrawnReply } from "./bot-reply-bubble.tsx";

/** What the Bot said, under what came with it, and above what became of it. */
export function BotReplyMessage({
  item,
  items,
  botName,
  cards,
  onRetryCard,
}: {
  readonly item: Extract<BotConversationItem, { readonly kind: "assistant_message" }>;
  /** Those of its conversation. */
  readonly items: readonly BotConversationItem[];
  readonly botName: string;
  readonly cards: Iterable<BotDecisionCardView>;
  /** Undefined while its computer is away. */
  readonly onRetryCard: ((card: UnansweredCard) => void) | undefined;
}) {
  const withdrawn = withdrawnText(item);
  const again = onRetryCard && withdrawnCard(item, cards);
  const after = items[items.findIndex(({ id }) => id === item.id) + 1];
  return (
    <View testID={`bot-msg-assistant-${item.seq}`} className="gap-1.5">
      <BotAttachments
        attachments={item.attachments}
        botId={item.botId}
        conversationId={item.conversationId}
        side="start"
      />
      <View className="gap-[8px]">
        {item.parts.map(
          (part) =>
            part.kind === "text" && part.text && <BotReplyBubble key={part.id} text={part.text} />,
        )}
        {withdrawn !== "" && (
          <BotWithdrawnReply
            text={withdrawn}
            botName={botName}
            onTryAgain={again && (() => onRetryCard(again))}
          />
        )}
        {isStoppedReply(item, after) && <BotStoppedNote />}
      </View>
      <BotSkippedAttachments skipped={item.skippedAttachments} botName={botName} side="start" />
    </View>
  );
}
