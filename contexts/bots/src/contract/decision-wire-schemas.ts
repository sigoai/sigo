import { z } from "zod";

import { botSummarySchema, type BotSummary } from "./bot-summary-schemas.ts";
import { botConversationItemSchema, type BotConversationItem } from "./conversation-schemas.ts";
import { botIdSchema } from "./core-schemas.ts";
import { newBotDecisionAnswerSchema } from "./new-bot.ts";
import {
  botAutonomyLevelSchema,
  botDecisionCardViewSchema,
  botGuardrailRuleSchema,
  connectorDecisionAnswerSchema,
  errorDecisionAnswerSchema,
  guardrailDecisionAnswerSchema,
  localTaskInboxEntrySchema,
  questionDecisionAnswerSchema,
  settingDecisionAnswerSchema,
  type BotAutonomyLevel,
  type BotDecisionAnswer,
  type BotDecisionCardView,
  type BotGuardrailRule,
  type LocalTaskInboxEntry,
} from "./tasks.ts";

// ---- DecisionCards, Policy, and Bot Inbox Wire Schemas ----

const botDecisionAnswerSchema: z.ZodType<BotDecisionAnswer> = z.union([
  questionDecisionAnswerSchema,
  guardrailDecisionAnswerSchema,
  errorDecisionAnswerSchema,
  settingDecisionAnswerSchema,
  newBotDecisionAnswerSchema,
  connectorDecisionAnswerSchema,
]);

export interface AnswerDecisionCardRequest {
  readonly botId: string;
  readonly cardId: string;
  readonly expectedVersion: number;
  readonly answer: BotDecisionAnswer;
  readonly deviceLabel?: string | undefined;
}

export const answerDecisionCardRequestSchema: z.ZodType<AnswerDecisionCardRequest> = z.object({
  botId: botIdSchema,
  cardId: z.string().min(1).max(128),
  expectedVersion: z.number().int().positive(),
  answer: botDecisionAnswerSchema,
  deviceLabel: z.string().trim().min(1).max(120).optional(),
});

export type AnswerDecisionCardResponse =
  | {
      readonly ok: true;
      readonly card: BotDecisionCardView;
      readonly bot: BotSummary;
    }
  | {
      readonly ok: false;
      readonly reason: "conflict" | "already_settled" | "expired" | "invalid_answer" | "not_found";
      readonly detail?: string | undefined;
      readonly card?: BotDecisionCardView | undefined;
    };

export const answerDecisionCardResponseSchema: z.ZodType<AnswerDecisionCardResponse> =
  z.discriminatedUnion("ok", [
    z.object({
      ok: z.literal(true),
      card: botDecisionCardViewSchema,
      bot: botSummarySchema,
    }),
    z.object({
      ok: z.literal(false),
      reason: z.enum(["conflict", "already_settled", "expired", "invalid_answer", "not_found"]),
      detail: z.string().optional(),
      card: botDecisionCardViewSchema.optional(),
    }),
  ]);

export interface ReplyDecisionCardRequest {
  readonly botId: string;
  readonly cardId: string;
  readonly text: string;
  readonly operationId: string;
}

export const replyDecisionCardRequestSchema: z.ZodType<ReplyDecisionCardRequest> = z.object({
  botId: botIdSchema,
  cardId: z.string().min(1).max(128),
  text: z.string().trim().min(1).max(32_000),
  operationId: z.string().min(1).max(128),
});

export interface ReplyDecisionCardResponse {
  readonly bot: BotSummary;
  readonly userItem: BotConversationItem;
}

export const replyDecisionCardResponseSchema: z.ZodType<ReplyDecisionCardResponse> = z.object({
  bot: botSummarySchema,
  userItem: botConversationItemSchema,
});

export interface UpdateBotPolicyRequest {
  readonly botId: string;
  readonly autonomyLevel?: BotAutonomyLevel | undefined;
  readonly guardrails?: readonly BotGuardrailRule[] | undefined;
}

export const updateBotPolicyRequestSchema: z.ZodType<UpdateBotPolicyRequest> = z.object({
  botId: botIdSchema,
  autonomyLevel: botAutonomyLevelSchema.optional(),
  guardrails: z.array(botGuardrailRuleSchema).max(32).optional(),
});

export interface UpdateBotPolicyResponse {
  readonly bot: BotSummary;
}

export const updateBotPolicyResponseSchema: z.ZodType<UpdateBotPolicyResponse> = z.object({
  bot: botSummarySchema,
});

export interface BotInboxResponse {
  readonly environmentId: string;
  readonly revision: number;
  /** The longest wait first. */
  readonly localTasks: readonly LocalTaskInboxEntry[];
}

export const botInboxResponseSchema: z.ZodType<BotInboxResponse> = z.object({
  environmentId: z.string().min(1).max(128),
  revision: z.number().int().nonnegative(),
  localTasks: z.array(localTaskInboxEntrySchema),
});
