import type { BotDecisionAnswer, BotDecisionCardView } from "@sigo/bots/contract";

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
