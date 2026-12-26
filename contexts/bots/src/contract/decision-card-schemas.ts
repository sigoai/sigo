import { z } from "zod";

import {
  deliveryDecisionAnswerSchema,
  deliveryDecisionPayloadSchema,
  errorDecisionAnswerSchema,
  errorDecisionPayloadSchema,
  guardrailDecisionAnswerSchema,
  guardrailDecisionPayloadSchema,
  questionDecisionAnswerSchema,
  questionDecisionPayloadSchema,
  settingDecisionAnswerSchema,
  settingDecisionPayloadSchema,
  type DeliveryDecisionAnswer,
  type DeliveryDecisionPayload,
  type ErrorDecisionAnswer,
  type ErrorDecisionPayload,
  type GuardrailDecisionAnswer,
  type GuardrailDecisionPayload,
  type QuestionDecisionAnswer,
  type QuestionDecisionPayload,
  type SettingDecisionAnswer,
  type SettingDecisionPayload,
} from "./decision-payloads.ts";
import { botDecisionStatusSchema, type BotDecisionStatus } from "./decision-payloads.ts";

/** Whether Retry can run the turn of this card again. */
export function canRetryTurn(payload: ErrorDecisionPayload): boolean {
  return payload.retryItemId !== undefined || payload.retryTurnId !== undefined;
}

export function isTurnErrorCard(card: BotDecisionCardView): boolean {
  return (
    card.kind === "error" &&
    (card.payload.cause === "model" || card.payload.cause === "interrupted")
  );
}

/** Delivery payload rendered on the `Delivery` `DecisionCard` (SIGO-373, Decision 0050). */

export type BotDecisionAnswer =
  | QuestionDecisionAnswer
  | GuardrailDecisionAnswer
  | ErrorDecisionAnswer
  | DeliveryDecisionAnswer
  | SettingDecisionAnswer;

export type BotDecisionCardView =
  | {
      readonly id: string;
      readonly botId: string;
      readonly taskId?: string | undefined;
      readonly taskNumber?: number | undefined;
      readonly kind: "question";
      readonly status: BotDecisionStatus;
      readonly version: number;
      readonly payload: QuestionDecisionPayload;
      readonly answer?: QuestionDecisionAnswer | undefined;
      readonly answeredBy?: string | undefined;
      readonly staleReason?: string | undefined;
      readonly createdAt: number;
      readonly updatedAt: number;
      readonly expiresAt?: number | undefined;
      readonly settledAt?: number | undefined;
    }
  | {
      readonly id: string;
      readonly botId: string;
      readonly taskId?: string | undefined;
      readonly taskNumber?: number | undefined;
      readonly kind: "guardrail";
      readonly status: BotDecisionStatus;
      readonly version: number;
      readonly payload: GuardrailDecisionPayload;
      readonly answer?: GuardrailDecisionAnswer | undefined;
      readonly answeredBy?: string | undefined;
      readonly staleReason?: string | undefined;
      readonly createdAt: number;
      readonly updatedAt: number;
      readonly expiresAt?: number | undefined;
      readonly settledAt?: number | undefined;
    }
  | {
      readonly id: string;
      readonly botId: string;
      readonly taskId?: string | undefined;
      readonly taskNumber?: number | undefined;
      readonly kind: "error";
      readonly status: BotDecisionStatus;
      readonly version: number;
      readonly payload: ErrorDecisionPayload;
      readonly answer?: ErrorDecisionAnswer | undefined;
      readonly answeredBy?: string | undefined;
      readonly staleReason?: string | undefined;
      readonly createdAt: number;
      readonly updatedAt: number;
      readonly expiresAt?: number | undefined;
      readonly settledAt?: number | undefined;
    }
  | {
      readonly id: string;
      readonly botId: string;
      readonly taskId?: string | undefined;
      readonly taskNumber?: number | undefined;
      readonly kind: "delivery";
      readonly status: BotDecisionStatus;
      readonly version: number;
      readonly payload: DeliveryDecisionPayload;
      readonly answer?: DeliveryDecisionAnswer | undefined;
      readonly answeredBy?: string | undefined;
      readonly staleReason?: string | undefined;
      readonly createdAt: number;
      readonly updatedAt: number;
      readonly expiresAt?: number | undefined;
      readonly settledAt?: number | undefined;
    }
  | {
      readonly id: string;
      readonly botId: string;
      readonly taskId?: string | undefined;
      readonly taskNumber?: number | undefined;
      readonly kind: "setting";
      readonly status: BotDecisionStatus;
      readonly version: number;
      readonly payload: SettingDecisionPayload;
      readonly answer?: SettingDecisionAnswer | undefined;
      readonly answeredBy?: string | undefined;
      readonly staleReason?: string | undefined;
      readonly createdAt: number;
      readonly updatedAt: number;
      readonly expiresAt?: number | undefined;
      readonly settledAt?: number | undefined;
    };

const decisionCardBaseFields = {
  id: z.string().min(1).max(128),
  botId: z.string().min(1).max(64),
  taskId: z.string().min(1).max(128).optional(),
  taskNumber: z.number().int().positive().optional(),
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
      answer: questionDecisionAnswerSchema.optional(),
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
      answer: errorDecisionAnswerSchema.optional(),
    }),
    z.object({
      ...decisionCardBaseFields,
      kind: z.literal("delivery"),
      payload: deliveryDecisionPayloadSchema,
      answer: deliveryDecisionAnswerSchema.optional(),
    }),
    z.object({
      ...decisionCardBaseFields,
      kind: z.literal("setting"),
      payload: settingDecisionPayloadSchema,
      answer: settingDecisionAnswerSchema.optional(),
    }),
  ],
);
