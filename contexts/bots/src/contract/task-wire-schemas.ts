import { z } from "zod";

import { botSummarySchema, type BotSummary } from "./bot-summary-schemas.ts";
import { botConversationItemSchema, type BotConversationItem } from "./conversation-schemas.ts";
import { botIdSchema } from "./core-schemas.ts";
import { botDeliveryProofSchema, type BotDeliveryProof } from "./delivery.ts";
import {
  botAutonomyLevelSchema,
  botDecisionCardViewSchema,
  botDelegatedAnswerSchema,
  botGuardrailRuleSchema,
  botTaskCriterionSchema,
  botTaskInboxEntrySchema,
  botTaskSchema,
  botTaskStatusSchema,
  deliveryDecisionAnswerSchema,
  errorDecisionAnswerSchema,
  guardrailDecisionAnswerSchema,
  questionDecisionAnswerSchema,
  settingDecisionAnswerSchema,
  type BotAutonomyLevel,
  type BotDecisionAnswer,
  type BotDecisionCardView,
  type BotDelegatedAnswer,
  type BotGuardrailRule,
  type BotTask,
  type BotTaskCriterion,
  type BotTaskInboxEntry,
  type BotTaskStatus,
} from "./tasks.ts";

// ---- Tasks, DecisionCards, DelegatedAnswers, Policy, and Bot Inbox Wire Schemas ----

export interface ListBotTasksRequest {
  readonly botId: string;
}

export const listBotTasksRequestSchema: z.ZodType<ListBotTasksRequest> = z.object({
  botId: botIdSchema,
});

export interface ListBotTasksResponse {
  readonly tasks: readonly BotTask[];
  readonly decisionCards: readonly BotDecisionCardView[];
  readonly delegatedAnswers: readonly BotDelegatedAnswer[];
}

export const listBotTasksResponseSchema: z.ZodType<ListBotTasksResponse> = z.object({
  tasks: z.array(botTaskSchema),
  decisionCards: z.array(botDecisionCardViewSchema),
  delegatedAnswers: z.array(botDelegatedAnswerSchema),
});

export interface CreateBotTaskRequest {
  readonly botId: string;
  readonly title: string;
  readonly source?: string | undefined;
  readonly acceptanceCriteria?: readonly string[] | undefined;
  readonly startSession?: boolean | undefined;
  readonly command?: string | undefined;
  readonly cwd?: string | undefined;
}

export const createBotTaskRequestSchema: z.ZodType<CreateBotTaskRequest> = z.object({
  botId: botIdSchema,
  title: z.string().trim().min(1).max(200),
  source: z.string().trim().min(1).max(80).optional(),
  acceptanceCriteria: z.array(z.string().trim().min(1).max(400)).max(20).optional(),
  startSession: z.boolean().optional(),
  command: z.string().trim().min(1).max(1000).optional(),
  cwd: z.string().trim().min(1).max(4096).optional(),
});

export interface CreateBotTaskResponse {
  readonly bot: BotSummary;
  readonly task: BotTask;
}

export const createBotTaskResponseSchema: z.ZodType<CreateBotTaskResponse> = z.object({
  bot: botSummarySchema,
  task: botTaskSchema,
});

export interface UpdateBotTaskRequest {
  readonly botId: string;
  readonly taskId: string;
  readonly action: "mark_read" | "cancel" | "set_status";
  readonly status?: BotTaskStatus | undefined;
  readonly criteria?: readonly BotTaskCriterion[] | undefined;
}

export const updateBotTaskRequestSchema: z.ZodType<UpdateBotTaskRequest> = z.object({
  botId: botIdSchema,
  taskId: z.string().min(1).max(128),
  action: z.enum(["mark_read", "cancel", "set_status"]),
  status: botTaskStatusSchema.optional(),
  criteria: z.array(botTaskCriterionSchema).max(20).optional(),
});

export interface UpdateBotTaskResponse {
  readonly bot: BotSummary;
  readonly task: BotTask;
}

export const updateBotTaskResponseSchema: z.ZodType<UpdateBotTaskResponse> = z.object({
  bot: botSummarySchema,
  task: botTaskSchema,
});

const botDecisionAnswerSchema: z.ZodType<BotDecisionAnswer> = z.union([
  questionDecisionAnswerSchema,
  guardrailDecisionAnswerSchema,
  errorDecisionAnswerSchema,
  deliveryDecisionAnswerSchema,
  settingDecisionAnswerSchema,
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
      readonly task?: BotTask | undefined;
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
      task: botTaskSchema.optional(),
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
  readonly routedToTerminal: boolean;
}

export const replyDecisionCardResponseSchema: z.ZodType<ReplyDecisionCardResponse> = z.object({
  bot: botSummarySchema,
  userItem: botConversationItemSchema,
  routedToTerminal: z.boolean(),
});

export interface CorrectDelegatedAnswerRequest {
  readonly botId: string;
  readonly delegatedAnswerId: string;
  readonly correction: string;
}

export const correctDelegatedAnswerRequestSchema: z.ZodType<CorrectDelegatedAnswerRequest> =
  z.object({
    botId: botIdSchema,
    delegatedAnswerId: z.string().min(1).max(128),
    correction: z.string().trim().min(1).max(4000),
  });

export interface CorrectDelegatedAnswerResponse {
  readonly bot: BotSummary;
  readonly delegatedAnswer: BotDelegatedAnswer;
  readonly routedToTerminal: boolean;
}

export const correctDelegatedAnswerResponseSchema: z.ZodType<CorrectDelegatedAnswerResponse> =
  z.object({
    bot: botSummarySchema,
    delegatedAnswer: botDelegatedAnswerSchema,
    routedToTerminal: z.boolean(),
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

export interface SubmitDeliveryProofResponse {
  readonly proof: BotDeliveryProof;
  readonly card: BotDecisionCardView;
  readonly task: BotTask;
  readonly bot: BotSummary;
}

export const submitDeliveryProofResponseSchema: z.ZodType<SubmitDeliveryProofResponse> = z.object({
  proof: botDeliveryProofSchema,
  card: botDecisionCardViewSchema,
  task: botTaskSchema,
  bot: botSummarySchema,
});

export interface BotInboxResponse {
  readonly environmentId: string;
  readonly revision: number;
  readonly entries: readonly BotTaskInboxEntry[];
}

export const botInboxResponseSchema: z.ZodType<BotInboxResponse> = z.object({
  environmentId: z.string().min(1).max(128),
  revision: z.number().int().nonnegative(),
  entries: z.array(botTaskInboxEntrySchema),
});
