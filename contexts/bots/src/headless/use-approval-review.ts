import {
  approvalCause,
  reviewApproval,
  wholeFields,
  type ApprovalCause,
  type ApprovalReview,
  type BotDecisionCardView,
} from "../contract.ts";
import { useTextReading, type TextReading } from "./use-text-reading.ts";

/** What a guardrail card shows of its request and why it asks. Both are absent on other cards. */
export interface CardApprovalReview {
  readonly review: ApprovalReview | undefined;
  readonly cause: ApprovalCause | undefined;
  /** Changes with the text, so that a new text starts at its first line. */
  readonly textKey: string;
  readonly reading: TextReading;
}

export function useApprovalReview(
  card: BotDecisionCardView,
  botName: string | undefined,
): CardApprovalReview {
  // A new version of the card can hold other text, so it has to be read again.
  const textKey = `${card.id}:${card.version}`;
  const reading = useTextReading(textKey);
  const guardrail = card.kind === "guardrail" ? card.payload : undefined;
  const proposal = card.kind === "question" ? card.payload.proposal : undefined;
  const review = proposal
    ? wholeFields([
        { label: "Description", value: proposal.description },
        ...proposal.checklist.map((value, index) => ({ label: String(index + 1), value })),
      ])
    : guardrail && reviewApproval(guardrail);
  return {
    review,
    cause: guardrail && approvalCause(guardrail, botName ?? "The Bot"),
    textKey,
    reading,
  };
}
