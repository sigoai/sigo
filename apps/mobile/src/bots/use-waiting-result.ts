// The result in the card at the bottom of a Bot's chat (decision 0279). A question comes before it, because work stands
// still until that is answered.
import { newerResult, type BotAsk, type LocalTaskCard } from "@sigo/bots/headless";
import { useEffect, useState } from "react";

import { motionDurations } from "../ui/foundation/motionTokens.ts";
import { softTap } from "../ui/foundation/softTap.ts";

export type WaitingResult = Extract<LocalTaskCard, { readonly kind: "review" | "leftover" }>;

export interface WaitingInChat {
  readonly result: WaitingResult | undefined;
  /** What comes after the result that the person went to, or before any other. */
  readonly asks: readonly BotAsk[];
  /** The cards without a place of their own at the bottom, for the text. */
  readonly settled: readonly LocalTaskCard[];
  /** Leads to the result that took the place of the shown one. */
  readonly showNewer: (() => void) | undefined;
}

const isResult = (card: LocalTaskCard): card is WaitingResult =>
  card.kind === "review" || card.kind === "leftover";

/**
 * It stays for a moment after it was accepted, and nothing takes its place under the finger when a newer one came (rule
 * A21).
 */
function stays(card: WaitingResult, asked: boolean): boolean {
  if (card.kind !== "review") return false;
  const { review } = card.view;
  return review.state === "accepted"
    ? card.answeredHere
    : review.state === "superseded" && review.onScreen && !asked;
}

export function useWaitingResult(
  cards: readonly LocalTaskCard[],
  asks: readonly BotAsk[],
  goneTo: {
    readonly taskId: string | undefined;
    readonly linked: string | undefined;
    /** Something else is asked first: whether old messages are still wanted. */
    readonly asked: boolean;
  },
): WaitingInChat {
  /** What the person sees there, until it is let go. */
  const [shown, setShown] = useState<string>();
  const results = cards.filter(isResult);
  const open = results.filter((card) => card.open);
  const wanted = open.find(
    ({ key, task }) => key === goneTo.linked || (!goneTo.linked && task.id === goneTo.taskId),
  );
  const asked = goneTo.asked || asks.length > 0;
  const kept = results.find((card) => card.key === shown && !card.open && stays(card, asked));
  const result = kept ?? wanted ?? (asked ? undefined : open[0]);
  if (shown !== result?.key) setShown(result?.key);

  const accepted =
    kept?.kind === "review" && kept.view.review.state === "accepted" ? kept.key : undefined;
  useEffect(() => {
    if (accepted === undefined) return undefined;
    softTap();
    const timer = setTimeout(() => setShown(undefined), motionDurations.acceptedHold);
    return () => clearTimeout(timer);
  }, [accepted]);

  const newer = newerResult(cards, kept);
  return {
    result,
    asks: result ? [] : asks,
    settled: cards
      .filter((card) => !card.open && card.key !== result?.key && card.kind !== "answers")
      .map(asHistory),
    showNewer: newer && (() => setShown(newer.key)),
  };
}

/** In the text a result that was replaced is one line. */
function asHistory(card: LocalTaskCard): LocalTaskCard {
  if (card.kind !== "review" || card.view.review.state !== "superseded") return card;
  const review = { ...card.view.review, onScreen: false };
  return { ...card, view: { ...card.view, review } };
}
