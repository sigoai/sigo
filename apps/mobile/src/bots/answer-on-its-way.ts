import {
  messageKey,
  type BotConversationItem,
  type BotDecisionAnswer,
  type BotDecisionCardView,
  type OutgoingMessage,
} from "@sigo/bots/contract";
import type { OutgoingConversation } from "@sigo/bots/headless";

export interface AnswerOnItsWay {
  readonly cardId: string;
  readonly answer: BotDecisionAnswer;
  /** This device. */
  readonly answeredBy: string;
}

/** Nothing starts or is allowed by this answer: it only says something. */
function onlySays(
  card: BotDecisionCardView,
): card is Extract<BotDecisionCardView, { kind: "question" }> {
  return card.kind === "question" && !card.payload.proposal;
}

/** The words of a pressed answer that become a bubble, or none. */
export function saidWords(card: BotDecisionCardView, answer: BotDecisionAnswer): string {
  return onlySays(card) && "label" in answer ? answer.label : "";
}

/**
 * A question of the Bot counts as answered from the press on (decision 0279). When the answer does not arrive, nothing says
 * so any more and the card waits again. What starts or allows something waits for the computer.
 */
export function withAnswerOnItsWay(
  cards: readonly BotDecisionCardView[],
  sent: AnswerOnItsWay | undefined,
): readonly BotDecisionCardView[] {
  if (!sent) return cards;
  return cards.map((card) =>
    card.id === sent.cardId && card.status === "pending" && onlySays(card) && "kind" in sent.answer
      ? {
          ...card,
          status: "answered",
          answeredBy: sent.answeredBy,
          answer: { ...sent.answer, source: { kind: "trusted_device" } },
        }
      : card,
  );
}

/**
 * Words that answer a card are a message from the press on, as any other (decision 0277). They are not kept: when they do
 * not arrive they go back to the field, and the card waits again.
 */
export function withReplyOnItsWay(
  outgoing: OutgoingConversation,
  reply: { readonly operationId?: string; readonly text: string } | undefined,
  {
    conversationId,
    items,
    now,
  }: {
    readonly conversationId: string | undefined;
    readonly items: readonly BotConversationItem[];
    readonly now: number;
  },
): OutgoingConversation {
  const operationId = reply?.operationId;
  if (!reply || operationId === undefined || conversationId === undefined) return outgoing;
  if (items.some((item) => messageKey(item) === operationId)) return outgoing;
  const message: OutgoingMessage = {
    operationId,
    conversationId,
    opensConversation: false,
    text: reply.text,
    attachments: [],
    afterSeq: items.at(-1)?.seq ?? 0,
    wantedAt: now,
    progress: { state: "sending", since: now },
  };
  return {
    ...outgoing,
    messages: [...outgoing.messages, message],
    deliveryOf: (each) =>
      each.operationId === operationId ? { state: "delivered" } : outgoing.deliveryOf(each),
  };
}
