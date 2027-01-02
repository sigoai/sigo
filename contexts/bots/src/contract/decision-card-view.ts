// What a card of the Bot itself says: the words of a turn without an answer, and the one line of a settled card
// (design decision 0225). Presentational, like review-view.ts.
import type { BotDecisionCardView } from "./decision-card-schemas.ts";
import { canRetryTurn } from "./decision-card-schemas.ts";
import type {
  ErrorDecisionAnswer,
  ErrorDecisionPayload,
  SettledQuestionAnswer,
} from "./decision-payloads.ts";
import { newBotLine } from "./new-bot.ts";
import type { SettledLine } from "./review-view.ts";

export type TurnErrorStep = { readonly label: string } & (
  | { readonly answer: ErrorDecisionAnswer }
  /** What the step opens: the models of the Bot, or the question `Start fresh?`. */
  | { readonly opens: "models" | "fresh_start" }
);

export interface TurnErrorWords {
  readonly title: string;
  readonly text: string;
  /** What the person had sent. */
  readonly message?: string;
  /** The last output of the agent as it is. Untrusted, never Markdown. */
  readonly said?: { readonly label: string; readonly text: string };
  /** The way on comes first. */
  readonly steps: readonly TurnErrorStep[];
}

export function turnErrorWords(payload: ErrorDecisionPayload, botName: string): TurnErrorWords {
  const canRetry = canRetryTurn(payload);
  const retry: readonly TurnErrorStep[] = canRetry
    ? [{ label: "Retry", answer: { decision: "retry" } }]
    : [];
  const dismiss: TurnErrorStep = { label: "Dismiss", answer: { decision: "dismiss" } };
  if (payload.cause === "interrupted")
    return {
      title:
        payload.retryItemId === undefined
          ? "Work on a Task was not finished"
          : "Your message was not finished",
      text: `${payload.summary} Part of it may be done already.`,
      ...(payload.quote && { message: payload.quote }),
      steps: [...retry, dismiss],
    };
  if (payload.cause === "context_full")
    return {
      title: payload.title,
      text: payload.summary,
      steps: [
        canRetry ? { label: "Try again", answer: { decision: "retry" } } : dismiss,
        { label: "Start fresh\u2026", opens: "fresh_start" },
      ],
    };
  const tail = payload.outputTail ?? [];
  return {
    title: `${botName} did not get an answer`,
    text:
      payload.retryItemId === undefined
        ? payload.summary
        : `${payload.summary} Retry sends your message again.`,
    ...(tail.length > 0 && {
      said: { label: `What ${payload.agentLabel ?? "the agent"} said`, text: tail.join("\n") },
    }),
    steps: [
      ...retry,
      { label: "Use another model", opens: "models" },
      ...(canRetry ? [] : [dismiss]),
    ],
  };
}

/** Undefined while the card itself is asked at the bottom of the conversation. */
export function decisionCardLine(
  card: BotDecisionCardView,
  when: string,
  currentDeviceLabel: string,
): SettledLine | undefined {
  if (card.kind === "new_bot") return newBotLine(card, currentDeviceLabel);
  // Cards about a result, and old failures of a Task, are history also when nobody answered them.
  if (card.status === "pending" && card.kind !== "delivery") return undefined;
  if (card.status !== "answered")
    return { result: "No longer needed", note: card.staleReason ?? when };
  // Two groups can ask for the same Task, and the source keeps the two lines apart (decision 0219).
  if (card.kind === "question" && card.payload.proposal)
    return {
      result: chosen(card),
      note: card.origin ? `\u2068${card.origin.sourceLabel}\u2069 \u00b7 ${when}` : when,
    };
  const where = answeredWhere(card, currentDeviceLabel);
  return {
    result: chosen(card),
    note: where === undefined ? when : `${where} \u00b7 ${when}`,
  };
}

/** In which chat app or on which other device a card was answered. Undefined for this device. */
export function answeredWhere(
  card: BotDecisionCardView,
  currentDeviceLabel: string,
): string | undefined {
  if (card.kind === "question" && card.answer?.source.kind === "chat_account")
    return `Answered via \u2068${card.answer.source.label}\u2069`;
  const by = card.answeredBy?.trim();
  return by && by !== "You" && by.toLowerCase() !== currentDeviceLabel.trim().toLowerCase()
    ? `Answered on ${by}`
    : undefined;
}

function chosen(card: Exclude<BotDecisionCardView, { kind: "new_bot" }>): string {
  switch (card.kind) {
    case "question":
      return (card.answer && replyText(card.answer, card.payload.questions)) || "Answered";
    case "guardrail":
      return card.answer?.decision === "reject" ? "Declined" : "Approved";
    case "delivery":
      return card.answer?.decision === "request_changes" ? "You asked for changes" : "Accepted";
    case "error":
      switch (card.answer?.decision) {
        case "retry":
          return "Sent again";
        case "dismiss":
          return "Dismissed";
        case "cancel_task":
          return "Task canceled";
        default:
          return "You said what to try";
      }
    case "setting":
      return card.answer?.decision === "later"
        ? (card.payload.secondaryLabel ?? "Later")
        : card.payload.primaryLabel;
    case "connector":
      if (card.answer?.decision === "not_now") return "Not now";
      return { reconnect: "Signed in again", connect: "Connected", turn_on: "Turned on" }[
        card.payload.ask
      ];
  }
}

/** Several questions of one card: the picked options of each, in the order of the questions. */
function replyText(
  answer: SettledQuestionAnswer,
  questions: Extract<BotDecisionCardView, { kind: "question" }>["payload"]["questions"] = [],
): string {
  if (answer.kind === "option") return answer.label;
  if (answer.kind === "text") return answer.text;
  return questions
    .map(({ options }, index) =>
      options
        .filter(({ key }) => answer.picks[index]?.includes(key))
        .map(({ label }) => label)
        .join(", "),
    )
    .join("; ");
}
