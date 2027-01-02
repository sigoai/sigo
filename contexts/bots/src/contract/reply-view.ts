// What became of an answer that was shown while it was written (BotReply board, design decision 0277). Web and Mobile
// read the same states and the same words.
import { botReplyText } from "./bot-summary-schemas.ts";
import type { ActiveBotTurn, BotConversationItem } from "./conversation-schemas.ts";
import type { BotDecisionCardView } from "./decision-card-schemas.ts";
import type { UnansweredCard } from "./message-delivery.ts";

type Reply = Extract<BotConversationItem, { readonly kind: "assistant_message" }>;

/** The text that does not count any more. Empty for every other answer. */
export function withdrawnText({ parts }: Pick<Reply, "parts">): string {
  return parts.flatMap((part) => (part.kind === "withdrawn" ? [part.text] : [])).join("\n");
}

export const WITHDRAWN_LEAD = "Withdrawn.";

export function withdrawnReason(botName: string): string {
  return `${botName} used something it is not allowed to use, so do not rely on this.`;
}

/** The card that asks the model again, until somebody did. */
export function withdrawnCard(
  reply: Reply,
  cards: Iterable<BotDecisionCardView>,
): UnansweredCard | undefined {
  for (const card of cards)
    if (
      card.kind === "error" &&
      card.status === "pending" &&
      card.payload.retryItemId !== undefined &&
      card.payload.turnId === reply.turnId
    )
      return card;
  return undefined;
}

/** Whether the answer ended because the owner pressed Stop. The line about that stands under its text. */
export function isStoppedReply(
  reply: BotConversationItem | undefined,
  after: BotConversationItem | undefined,
): boolean {
  return (
    reply?.kind === "assistant_message" &&
    after?.kind === "system_notice" &&
    after.code === "stopped" &&
    after.seq === reply.seq + 1
  );
}

/**
 * Whether the conversation holds what the turn that runs wrote so far, so that it is not shown twice. A turn can keep a
 * text, wait for its owner and go on with another one.
 */
export function isLiveReplyKept(
  items: readonly BotConversationItem[],
  { turnId, parts }: ActiveBotTurn,
): boolean {
  const kept = items.findLast(
    (item): item is Reply => item.kind === "assistant_message" && item.turnId === turnId,
  );
  if (!kept) return false;
  const live = botReplyText(parts).trim();
  return live !== "" && live === (botReplyText(kept.parts) || withdrawnText(kept)).trim();
}
