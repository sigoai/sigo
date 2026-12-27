import { useState } from "react";

import {
  approvalCause,
  reviewApproval,
  reviewFields,
  type ApprovalCause,
  type ApprovalReview,
  type BotDecisionCardView,
} from "../contract.ts";

/** What a guardrail card shows of its request and why it asks. Both are absent on other cards. */
export interface CardApprovalReview {
  readonly review: ApprovalReview | undefined;
  readonly cause: ApprovalCause | undefined;
  readonly showFullText: () => void;
  readonly fullTextOpened: boolean;
}

export function useApprovalReview(
  card: BotDecisionCardView,
  botName: string | undefined,
): CardApprovalReview {
  const [openedText, setOpenedText] = useState<string | null>(null);
  // A new version of the card can hold other text, so it has to be opened again.
  const textKey = `${card.id}:${card.version}`;
  const guardrail = card.kind === "guardrail" ? card.payload : undefined;
  const proposal = card.kind === "question" ? card.payload.proposal : undefined;
  const opened = openedText === textKey;
  const review = proposal
    ? reviewFields(
        [
          { label: "Description", value: proposal.description },
          ...proposal.checklist.map((value, index) => ({ label: String(index + 1), value })),
        ],
        opened,
      )
    : guardrail && reviewApproval(guardrail, opened);
  return {
    review:
      proposal && review?.state === "closed"
        ? { ...review, reason: "Show the full text to start it." }
        : review,
    cause: guardrail && approvalCause(guardrail, botName ?? "The Bot"),
    showFullText: () => setOpenedText(textKey),
    fullTextOpened: opened,
  };
}
