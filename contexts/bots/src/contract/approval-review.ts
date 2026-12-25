import type { ApprovalField, GuardrailDecisionPayload } from "./decision-payloads.ts";

/** A longer value starts closed on the card, and Approve waits until it was opened. */
const MAX_SHOWN_CHARACTERS = 600;
const MAX_SHOWN_LINES = 12;

/** Host daemons without `fields` cut the text of a request at 240 characters or later, unmarked. */
const UNMARKED_CUT_CHARACTERS = 240;

export interface ApprovalReviewField {
  readonly label: string;
  readonly text: string;
  /** Characters of the value that `text` leaves out. */
  readonly hidden: number;
}

export type ApprovalReview = {
  readonly fields: readonly ApprovalReviewField[];
} & (
  | { readonly state: "ready" }
  /** Some text is left out; showing all of it makes the review `ready`. */
  | { readonly state: "closed"; readonly reason: string }
  /** This device cannot show the whole text, so it must not approve. */
  | { readonly state: "blocked"; readonly reason: string }
);

const APPROVAL_CLOSED_REASON = "Show the full text to approve.";

/** What a guardrail card shows of its action, and whether approving it is allowed yet. */
export function reviewApproval(
  payload: GuardrailDecisionPayload,
  fullTextOpened: boolean,
): ApprovalReview {
  if (payload.fields === undefined) {
    const fields = [{ label: "Pending action", text: payload.actionCommand, hidden: 0 }];
    if (payload.fullTextRequired === true) {
      return {
        fields,
        state: "blocked",
        reason: "The whole request cannot be shown here, so it cannot be approved here.",
      };
    }
    return countCharacters(payload.actionCommand) < UNMARKED_CUT_CHARACTERS
      ? { fields, state: "ready" }
      : {
          fields,
          state: "blocked",
          reason: "This text may be cut. Update Sigo on the Bot's computer to approve it here.",
        };
  }
  return reviewFields(payload.fields, fullTextOpened);
}

/** The same review for values that do not come with a guardrail card. */
export function reviewFields(
  values: readonly ApprovalField[],
  fullTextOpened: boolean,
): ApprovalReview {
  const fields = values.map(({ label, value }) =>
    fullTextOpened ? { label, text: value, hidden: 0 } : { label, ...cutApprovalText(value) },
  );
  return fields.some(({ hidden }) => hidden > 0)
    ? { fields, state: "closed", reason: APPROVAL_CLOSED_REASON }
    : { fields, state: "ready" };
}

/** The start of a long text, and how many characters follow it. */
function cutApprovalText(value: string): { readonly text: string; readonly hidden: number } {
  const lines = value.split("\n");
  const start = Array.from(lines.slice(0, MAX_SHOWN_LINES).join("\n"))
    .slice(0, MAX_SHOWN_CHARACTERS)
    .join("");
  return { text: start, hidden: countCharacters(value.slice(start.length)) };
}

/** The mark that stands where a text is cut. */
export function formatApprovalCut(hidden: number): string {
  const count = hidden.toLocaleString("en-US");
  return `Cut here. ${count} more ${hidden === 1 ? "character" : "characters"}`;
}

function countCharacters(text: string): number {
  return Array.from(text).length;
}
