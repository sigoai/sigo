import { useState } from "react";

import {
  approvalCause,
  reviewApproval,
  type ApprovalCause,
  type ApprovalReview,
  type BotDecisionCardView,
} from "../contract.ts";

/** What a guardrail card shows of its request and why it asks. Both are absent on other cards. */
export interface CardApprovalReview {
  readonly review: ApprovalReview | undefined;
  readonly cause: ApprovalCause | undefined;
  readonly showFullText: () => void;
}

export function useApprovalReview(
  card: BotDecisionCardView,
  botName: string | undefined,
): CardApprovalReview {
  const [openedText, setOpenedText] = useState<string | null>(null);
  // A new version of the card can hold other text, so it has to be opened again.
  const textKey = `${card.id}:${card.version}`;
  const guardrail = card.kind === "guardrail" ? card.payload : undefined;
  return {
    review: guardrail && reviewApproval(guardrail, openedText === textKey),
    cause: guardrail && approvalCause(guardrail, botName ?? "The Bot"),
    showFullText: () => setOpenedText(textKey),
  };
}
