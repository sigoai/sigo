import type { ApprovalField, GuardrailDecisionPayload } from "./decision-payloads.ts";

/** In a list of many values a longer one starts closed, and the approval waits until it was opened. */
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

/** The rule of a call that asks only because the Bot's model context holds text from outside. */
const OUTSIDE_TEXT_RULE = "tainted_write";

export interface ApprovalCause {
  /** `outside_text`: a fresh start of the Bot ends this cause. */
  readonly kind: "outside_text" | "rule";
  readonly label: string;
  readonly detail?: string | undefined;
}

/**
 * Why a guardrail card asks. The Host daemon names the rule in every version that has it, so the
 * words for text from outside are written here and also reach the cards of older Host daemons.
 */
export function approvalCause(
  { ruleId, ruleLabel, detail }: GuardrailDecisionPayload,
  botName: string,
): ApprovalCause {
  if (ruleId !== OUTSIDE_TEXT_RULE) {
    return { kind: "rule", label: ruleLabel, ...(detail !== undefined && { detail }) };
  }
  return {
    kind: "outside_text",
    label: "Text from outside in this conversation",
    detail: `${botName} received text from outside, such as from a connected service, so its changes need your approval. To end this, decide here, then start fresh in Bot settings.`,
  };
}

/**
 * What a guardrail card shows of its action, whole, and whether this device can approve it. That its end was on the
 * screen is up to `useTextReading`.
 */
export function reviewApproval(payload: GuardrailDecisionPayload): ApprovalReview {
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
  return wholeFields(payload.fields);
}

/** Values that stand whole in a text that scrolls. */
export function wholeFields(values: readonly ApprovalField[]): ApprovalReview {
  return {
    fields: values.map(({ label, value }) => ({ label, text: value, hidden: 0 })),
    state: "ready",
  };
}

/** Values in a page or a form, where each long one is cut until it was opened. */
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
