import { z } from "zod";

import { botAttachmentSchema, type BotAttachment } from "./attachments.ts";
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
import {
  newBotDecisionPayloadSchema,
  settledNewBotAnswerSchema,
  type NewBotDecisionAnswer,
  type NewBotDecisionPayload,
  type SettledNewBotAnswer,
} from "./new-bot.ts";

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
  | ConnectorDecisionAnswer
  | NewBotDecisionAnswer;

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
  /** Its conversation is the one of a Task, which no list of conversations has. */
  readonly inTaskConversation?: boolean | undefined;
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
        /** What a proposed Task hands to its agent with `Start`, as it is now. Absent without any. */
        readonly attachments?: readonly BotAttachment[] | undefined;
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
        readonly kind: "new_bot";
        readonly payload: NewBotDecisionPayload;
        readonly answer?: SettledNewBotAnswer | undefined;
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
  inTaskConversation: z.boolean().optional(),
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
      attachments: z.array(botAttachmentSchema).optional(),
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
      kind: z.literal("new_bot"),
      payload: newBotDecisionPayloadSchema,
      answer: settledNewBotAnswerSchema.optional(),
    }),
    z.object({
      ...decisionCardBaseFields,
      kind: z.literal("connector"),
      payload: connectorDecisionPayloadSchema,
      answer: settledConnectorAnswerSchema.optional(),
    }),
  ],
);

/** What an open connector card says under its title. `computer` stands inside a sentence. */
export function connectorCardText(
  { ask, account, why, proposalLevel }: ConnectorDecisionPayload,
  botName: string,
  computer: string,
): string {
  if (proposalLevel) {
    const level = proposalLevel === "read" ? "Read only" : "Read and write";
    return `Sign in to give ${botName} ${level} access.`;
  }
  if (ask === "reconnect") {
    const expired = account ? `The sign-in for ${account} expired.` : "The sign-in expired.";
    return `${expired} ${botName} goes on by itself once you are back.`;
  }
  const needs = why ? `${botName} needs it ${why}.` : `${botName} needs it to go on.`;
  if (ask === "connect") return needs;
  const at = `${computer.charAt(0).toUpperCase()}${computer.slice(1)}`;
  return `${needs} ${at} is already signed in${account ? ` as ${account}` : ""}.`;
}
