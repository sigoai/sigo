import { z } from "zod";

import { conversationIdSchema } from "./core-schemas.ts";
import {
  botDecisionStatusSchema,
  connectorDecisionPayloadSchema,
  deliveryDecisionPayloadSchema,
  errorDecisionPayloadSchema,
  guardrailDecisionAnswerSchema,
  guardrailDecisionPayloadSchema,
  questionDecisionPayloadSchema,
  settingDecisionAnswerSchema,
  settingDecisionPayloadSchema,
  settledConnectorAnswerSchema,
  settledDeliveryAnswerSchema,
  settledErrorAnswerSchema,
  settledQuestionAnswerSchema,
  type BotDecisionStatus,
  type ConnectorDecisionAnswer,
  type ConnectorDecisionPayload,
  type DeliveryDecisionPayload,
  type ErrorDecisionAnswer,
  type ErrorDecisionPayload,
  type GuardrailDecisionAnswer,
  type GuardrailDecisionPayload,
  type QuestionDecisionAnswer,
  type QuestionDecisionPayload,
  type SettingDecisionAnswer,
  type SettingDecisionPayload,
  type SettledConnectorAnswer,
  type SettledDeliveryAnswer,
  type SettledErrorAnswer,
  type SettledQuestionAnswer,
} from "./decision-payloads.ts";
import type { SettledLine } from "./review-view.ts";

/** Whether Retry can run the turn of this card again. */
export function canRetryTurn(payload: ErrorDecisionPayload): boolean {
  return payload.retryItemId !== undefined || payload.retryTurnId !== undefined;
}

/** Whether an `Error` card is about a turn of the Bot, and not an old one about a task. */
export function isTurnErrorCard(card: BotDecisionCardView): boolean {
  return (
    card.kind === "error" &&
    (card.payload.cause === "model" || card.payload.cause === "interrupted")
  );
}

/** What a person can answer. A card about a result only has the answer that it got. */
export type BotDecisionAnswer =
  | QuestionDecisionAnswer
  | GuardrailDecisionAnswer
  | ErrorDecisionAnswer
  | SettingDecisionAnswer
  | ConnectorDecisionAnswer;

export interface DecisionOrigin {
  readonly conversationId: string;
  readonly speaker: string;
  readonly title: string;
  readonly sourceLabel: string;
}

const decisionOriginSchema: z.ZodType<DecisionOrigin> = z.object({
  conversationId: conversationIdSchema,
  speaker: z.string().min(1).max(160),
  title: z.string().min(1).max(160),
  sourceLabel: z.string().min(1).max(160),
});

interface DecisionCardBase {
  readonly origin?: DecisionOrigin | undefined;
  readonly turnId?: string | undefined;
  readonly id: string;
  readonly botId: string;
  readonly conversationId: string;
  readonly status: BotDecisionStatus;
  readonly version: number;
  readonly answeredBy?: string | undefined;
  readonly staleReason?: string | undefined;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly expiresAt?: number | undefined;
  readonly settledAt?: number | undefined;
}

export type BotDecisionCardView = DecisionCardBase &
  (
    | {
        readonly kind: "question";
        readonly payload: QuestionDecisionPayload;
        readonly answer?: SettledQuestionAnswer | undefined;
      }
    | {
        readonly kind: "guardrail";
        readonly payload: GuardrailDecisionPayload;
        readonly answer?: GuardrailDecisionAnswer | undefined;
      }
    | {
        readonly kind: "error";
        readonly payload: ErrorDecisionPayload;
        readonly answer?: SettledErrorAnswer | undefined;
      }
    | {
        readonly kind: "delivery";
        readonly payload: DeliveryDecisionPayload;
        readonly answer?: SettledDeliveryAnswer | undefined;
      }
    | {
        readonly kind: "setting";
        readonly payload: SettingDecisionPayload;
        readonly answer?: SettingDecisionAnswer | undefined;
      }
    | {
        readonly kind: "connector";
        readonly payload: ConnectorDecisionPayload;
        readonly answer?: SettledConnectorAnswer | undefined;
      }
  );

const decisionCardBaseFields = {
  origin: decisionOriginSchema.optional(),
  turnId: z.string().min(1).max(128).optional(),
  id: z.string().min(1).max(128),
  botId: z.string().min(1).max(64),
  conversationId: conversationIdSchema,
  status: botDecisionStatusSchema,
  version: z.number().int().positive(),
  answeredBy: z.string().max(160).optional(),
  staleReason: z.string().max(400).optional(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  expiresAt: z.number().int().optional(),
  settledAt: z.number().int().optional(),
};

export const botDecisionCardViewSchema: z.ZodType<BotDecisionCardView> = z.discriminatedUnion(
  "kind",
  [
    z.object({
      ...decisionCardBaseFields,
      kind: z.literal("question"),
      payload: questionDecisionPayloadSchema,
      answer: settledQuestionAnswerSchema.optional(),
    }),
    z.object({
      ...decisionCardBaseFields,
      kind: z.literal("guardrail"),
      payload: guardrailDecisionPayloadSchema,
      answer: guardrailDecisionAnswerSchema.optional(),
    }),
    z.object({
      ...decisionCardBaseFields,
      kind: z.literal("error"),
      payload: errorDecisionPayloadSchema,
      answer: settledErrorAnswerSchema.optional(),
    }),
    z.object({
      ...decisionCardBaseFields,
      kind: z.literal("delivery"),
      payload: deliveryDecisionPayloadSchema,
      answer: settledDeliveryAnswerSchema.optional(),
    }),
    z.object({
      ...decisionCardBaseFields,
      kind: z.literal("setting"),
      payload: settingDecisionPayloadSchema,
      answer: settingDecisionAnswerSchema.optional(),
    }),
    z.object({
      ...decisionCardBaseFields,
      kind: z.literal("connector"),
      payload: connectorDecisionPayloadSchema,
      answer: settledConnectorAnswerSchema.optional(),
    }),
  ],
);

const CONNECTOR_DONE = {
  reconnect: "Signed in again",
  connect: "Connected",
  turn_on: "Turned on",
} as const;

/** What an open connector card says under its title. `computer` stands inside a sentence. */
export function connectorCardText(
  { ask, account, why }: ConnectorDecisionPayload,
  botName: string,
  computer: string,
): string {
  if (ask === "reconnect") {
    const expired = account ? `The sign-in for ${account} expired.` : "The sign-in expired.";
    return `${expired} ${botName} goes on by itself once you are back.`;
  }
  const needs = why ? `${botName} needs it ${why}.` : `${botName} needs it to go on.`;
  if (ask === "connect") return needs;
  const at = `${computer.charAt(0).toUpperCase()}${computer.slice(1)}`;
  return `${needs} ${at} is already signed in${account ? ` as ${account}` : ""}.`;
}

/** The one line of a connector card that is settled. Undefined while the card itself is shown. */
export function connectorCardLine(
  card: Extract<BotDecisionCardView, { kind: "connector" }>,
  when: string,
  currentDeviceLabel: string,
): SettledLine | undefined {
  if (card.status === "pending") return undefined;
  if (card.status !== "answered" || !card.answer)
    return { result: "No longer needed", note: card.staleReason ?? when };
  if (card.answer.decision === "done")
    return { result: CONNECTOR_DONE[card.payload.ask], note: when };
  const elsewhere = card.answeredBy !== undefined && card.answeredBy !== currentDeviceLabel;
  return {
    result: "Not now",
    note: elsewhere ? `Answered on ${card.answeredBy} \u00b7 ${when}` : when,
  };
}

/** Format a single-line collapsed summary for a settled DecisionCard (Decision 0050). */
export function formatDecisionResolvedLine(
  card: BotDecisionCardView,
  currentDeviceLabel?: string,
): { readonly text: string; readonly elsewhere: boolean } {
  const actor = card.answeredBy?.trim();
  const elsewhere = Boolean(
    actor &&
    actor !== "You" &&
    currentDeviceLabel !== undefined &&
    actor.toLowerCase() !== currentDeviceLabel.trim().toLowerCase(),
  );
  const onDevice = elsewhere && actor ? ` on ${actor}` : "";

  switch (card.kind) {
    case "question": {
      const answer = card.answer;
      const reply =
        answer?.kind === "option"
          ? answer.label
          : answer?.kind === "text"
            ? answer.text
            : answer?.kind === "picks"
              ? // Several questions: each one's picked labels, in question order.
                (card.payload.questions ?? [])
                  .map(({ options }, index) =>
                    options
                      .filter((option) => answer.picks[index]?.includes(option.key))
                      .map((option) => option.label)
                      .join(", "),
                  )
                  .join("; ")
              : "";
      if (answer?.source.kind === "chat_account") {
        const via = `Replied via \u2068${answer.source.label}\u2069`;
        return { text: reply ? `${via}: ${reply}` : via, elsewhere: true };
      }
      if (elsewhere && actor) {
        return { text: reply ? `Replied on ${actor}: ${reply}` : `Replied on ${actor}`, elsewhere };
      }
      return { text: reply ? `You replied: ${reply}` : "You replied", elsewhere: false };
    }
    case "guardrail": {
      if (card.answer?.decision === "reject") {
        const note = card.answer.note?.trim();
        if (elsewhere && actor) {
          return {
            text: note ? `Declined on ${actor}: ${note}` : `Declined on ${actor}`,
            elsewhere,
          };
        }
        return { text: note ? `You declined: ${note}` : "You declined", elsewhere: false };
      }
      return {
        text: elsewhere ? `Approved${onDevice}` : `You approved ${card.payload.title}`,
        elsewhere,
      };
    }
    case "delivery": {
      if (card.answer?.decision === "request_changes") {
        const note = card.answer.note.trim();
        if (elsewhere && actor) {
          return {
            text: note ? `Requested changes on ${actor}: ${note}` : `Requested changes on ${actor}`,
            elsewhere,
          };
        }
        return {
          text: note ? `You requested changes: ${note}` : "You requested changes",
          elsewhere: false,
        };
      }
      const prSuffix = card.payload.prLabel ? ` · ${card.payload.prLabel} merged to main` : "";
      return {
        text: elsewhere ? `Approved the merge${onDevice}` : `You approved the merge${prSuffix}`,
        elsewhere,
      };
    }
    case "error": {
      if (card.answer?.decision === "retry") {
        return {
          text: elsewhere && actor ? `Retried on ${actor}` : "You retried the message",
          elsewhere,
        };
      }
      if (card.answer?.decision === "dismiss") {
        return {
          text: elsewhere && actor ? `Dismissed on ${actor}` : "You dismissed it",
          elsewhere,
        };
      }
      if (card.answer?.decision === "cancel_task") {
        return {
          text: elsewhere ? `Canceled the task${onDevice}` : "You canceled the task",
          elsewhere,
        };
      }
      return {
        text: elsewhere ? `Sent new direction${onDevice}` : "You sent a new direction",
        elsewhere,
      };
    }
    case "setting": {
      if (card.answer?.decision === "later") {
        return { text: elsewhere ? `Deferred${onDevice}` : "Deferred for later", elsewhere };
      }
      return {
        text: elsewhere ? `Updated setting${onDevice}` : `Applied ${card.payload.title}`,
        elsewhere,
      };
    }
    case "connector": {
      const result =
        card.answer?.decision === "not_now" ? "Not now" : CONNECTOR_DONE[card.payload.ask];
      return {
        text: `${result} · ${card.payload.title}${elsewhere ? ` · Answered${onDevice}` : ""}`,
        elsewhere,
      };
    }
  }
}
