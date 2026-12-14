import { z } from "zod";

import { botSummarySchema, type BotSummary } from "./bot-summary-schemas.ts";
import {
  activeBotTurnSchema,
  botConversationItemSchema,
  botDocumentSchema,
  MAX_BOT_DOCUMENT_CHARS,
  type ActiveBotTurn,
  type BotConversationItem,
  type BotDocument,
} from "./conversation-schemas.ts";
import {
  botAgentDriverSchema,
  botAvatarSchema,
  botDocumentKindSchema,
  botIdSchema,
  botPresetIdSchema,
  botRuntimeTargetSchema,
  requestedBotConversationVersion,
  type BotAgentDriver,
  type BotDocumentKind,
  type BotRuntimeTarget,
} from "./core-schemas.ts";
import { botDeliveryProofSchema, type BotDeliveryProof } from "./delivery.ts";
import { botModelReadinessSchema, type BotModelReadiness } from "./model-readiness-schemas.ts";
import { type BotAvatar, type BotPresetId } from "./presets.ts";
import {
  botDecisionCardViewSchema,
  botDelegatedAnswerSchema,
  botTaskSchema,
  type BotDecisionCardView,
  type BotDelegatedAnswer,
  type BotTask,
} from "./tasks.ts";

// ---- Request & Response Wire Schemas ----

export interface CreateBotRequest {
  readonly name: string;
  readonly preset: BotPresetId;
  readonly avatar: BotAvatar;
  readonly responsibility?: string | undefined;
  readonly runtime?: BotRuntimeTarget | undefined;
  readonly agentDriver?: BotAgentDriver | undefined;
  readonly imports?:
    | {
        readonly soul?: string | undefined;
        readonly memory?: string | undefined;
        readonly agents?: string | undefined;
      }
    | undefined;
}

export const createBotRequestSchema: z.ZodType<CreateBotRequest> = z.object({
  name: z.string().trim().min(1).max(80),
  preset: botPresetIdSchema,
  avatar: botAvatarSchema,
  responsibility: z.string().max(2000).optional(),
  runtime: botRuntimeTargetSchema.optional(),
  agentDriver: botAgentDriverSchema.optional(),
  imports: z
    .object({
      soul: z.string().max(128_000).optional(),
      memory: z.string().max(128_000).optional(),
      agents: z.string().max(128_000).optional(),
    })
    .optional(),
});

/** Build the minimal blank `CreateBotRequest` shared by Web and Mobile New Bot flows. */
export function buildNewBotCreateRequest(input: {
  readonly name: string;
  readonly avatar: BotAvatar;
  readonly runtime: BotRuntimeTarget;
  readonly agentDriver?: BotAgentDriver | undefined;
}): CreateBotRequest {
  return {
    name: input.name.trim(),
    preset: "blank",
    avatar: input.avatar,
    responsibility: "",
    runtime: input.runtime,
    agentDriver: input.agentDriver ?? "claude-code",
  };
}

export interface CreateBotResponse {
  readonly bot: BotSummary;
  readonly items: readonly BotConversationItem[];
  readonly documents: readonly BotDocument[];
  /**
   * Model readiness right after create, once Host daemon picked the first `Ready` coding plan (or
   * none). Absent only when the Bot runtime has no Model readiness source.
   */
  readonly modelReadiness?: BotModelReadiness | undefined;
}

export interface ListBotsResponse {
  readonly environmentId: string;
  readonly revision: number;
  readonly bots: readonly BotSummary[];
}

export const listBotsResponseSchema: z.ZodType<ListBotsResponse> = z.object({
  environmentId: z.string().min(1).max(128),
  revision: z.number().int().nonnegative(),
  bots: z.array(botSummarySchema),
});

export interface GetBotRequest {
  readonly botId: string;
  readonly protocolVersion?: number | undefined;
}

export const getBotRequestSchema: z.ZodType<GetBotRequest> = z.object({
  botId: botIdSchema,
  protocolVersion: requestedBotConversationVersion,
});

export interface GetBotResponse {
  readonly bot: BotSummary;
  readonly items: readonly BotConversationItem[];
  readonly documents: readonly BotDocument[];
  readonly tasks: readonly BotTask[];
  readonly decisionCards: readonly BotDecisionCardView[];
  readonly delegatedAnswers: readonly BotDelegatedAnswer[];
  readonly proofs: readonly BotDeliveryProof[];
  readonly activeTurn: ActiveBotTurn | null;
  /** Absent only when the Bot runtime has no Model readiness source (tests without model access). */
  readonly modelReadiness?: BotModelReadiness | undefined;
}

export const createBotResponseSchema: z.ZodType<CreateBotResponse> = z.object({
  bot: botSummarySchema,
  items: z.array(botConversationItemSchema),
  documents: z.array(botDocumentSchema),
  modelReadiness: botModelReadinessSchema.optional(),
});

export const getBotResponseSchema: z.ZodType<GetBotResponse> = z.object({
  bot: botSummarySchema,
  items: z.array(botConversationItemSchema),
  documents: z.array(botDocumentSchema),
  tasks: z.array(botTaskSchema),
  decisionCards: z.array(botDecisionCardViewSchema),
  delegatedAnswers: z.array(botDelegatedAnswerSchema),
  proofs: z.array(botDeliveryProofSchema),
  activeTurn: activeBotTurnSchema.nullable(),
  modelReadiness: botModelReadinessSchema.optional(),
});

export interface SendBotMessageRequest {
  readonly botId: string;
  readonly text: string;
  readonly operationId: string;
  /** Optional untrusted external source label (e.g., `"github:issue"`, `"webhook:sentry"`): wraps text in randomized nonce fence and marks turn tainted. */
  readonly untrustedSource?: string | undefined;
}

export const sendBotMessageRequestSchema: z.ZodType<SendBotMessageRequest> = z.object({
  botId: botIdSchema,
  text: z.string().trim().min(1).max(32_000),
  operationId: z.string().min(1).max(128),
  untrustedSource: z.string().trim().min(1).max(160).optional(),
});

export interface SendBotMessageResponse {
  readonly bot: BotSummary;
  readonly turnId: string;
  readonly userItem: BotConversationItem;
  readonly steered: boolean;
}

export const sendBotMessageResponseSchema: z.ZodType<SendBotMessageResponse> = z.object({
  bot: botSummarySchema,
  turnId: z.string().min(1).max(128),
  userItem: botConversationItemSchema,
  steered: z.boolean(),
});

export interface StopBotTurnRequest {
  readonly botId: string;
  readonly turnId: string;
}

export const stopBotTurnRequestSchema: z.ZodType<StopBotTurnRequest> = z.object({
  botId: botIdSchema,
  turnId: z.string().min(1).max(128),
});

export type StopBotTurnResponse =
  | { readonly status: "stopped" }
  | { readonly status: "noop" }
  | {
      readonly status: "failed";
      readonly reason: "starting" | "finished" | "unavailable" | "still_working";
    };

export const stopBotTurnResponseSchema: z.ZodType<StopBotTurnResponse> = z.discriminatedUnion(
  "status",
  [
    z.object({ status: z.literal("stopped") }),
    z.object({ status: z.literal("noop") }),
    z.object({
      status: z.literal("failed"),
      reason: z.enum(["starting", "finished", "unavailable", "still_working"]),
    }),
  ],
);

export interface MarkBotReadRequest {
  readonly botId: string;
  readonly readSeq: number;
}

export const markBotReadRequestSchema: z.ZodType<MarkBotReadRequest> = z.object({
  botId: botIdSchema,
  readSeq: z.number().int().nonnegative(),
});

export interface MarkBotReadResponse {
  readonly bot: BotSummary;
}

export const markBotReadResponseSchema: z.ZodType<MarkBotReadResponse> = z.object({
  bot: botSummarySchema,
});

export interface UpdateBotRequest {
  readonly botId: string;
  readonly action: "pause" | "resume" | "rename";
  readonly name?: string | undefined;
}

export const updateBotRequestSchema: z.ZodType<UpdateBotRequest> = z.object({
  botId: botIdSchema,
  action: z.enum(["pause", "resume", "rename"]),
  name: z.string().trim().min(1).max(80).optional(),
});

export interface UpdateBotResponse {
  readonly bot: BotSummary;
}

export const updateBotResponseSchema: z.ZodType<UpdateBotResponse> = z.object({
  bot: botSummarySchema,
});

export interface GetBotDocumentRequest {
  readonly botId: string;
  readonly kind: BotDocumentKind;
}

export const getBotDocumentRequestSchema: z.ZodType<GetBotDocumentRequest> = z.object({
  botId: botIdSchema,
  kind: botDocumentKindSchema,
});

export interface GetBotDocumentResponse {
  readonly document: BotDocument;
}

export const getBotDocumentResponseSchema: z.ZodType<GetBotDocumentResponse> = z.object({
  document: botDocumentSchema,
});

export interface SaveBotDocumentRequest {
  readonly botId: string;
  readonly kind: BotDocumentKind;
  readonly content: string;
}

export const saveBotDocumentRequestSchema: z.ZodType<SaveBotDocumentRequest> = z.object({
  botId: botIdSchema,
  kind: botDocumentKindSchema,
  content: z.string().max(MAX_BOT_DOCUMENT_CHARS),
});

export interface SaveBotDocumentResponse {
  readonly document: BotDocument;
  readonly bot: BotSummary;
}

export const saveBotDocumentResponseSchema: z.ZodType<SaveBotDocumentResponse> = z.object({
  document: botDocumentSchema,
  bot: botSummarySchema,
});

export interface DeleteBotRequest {
  readonly botId: string;
}

export const deleteBotRequestSchema: z.ZodType<DeleteBotRequest> = z.object({
  botId: botIdSchema,
});

export interface DeleteBotResponse {
  readonly deleted: true;
  readonly botId: string;
}

export const deleteBotResponseSchema: z.ZodType<DeleteBotResponse> = z.object({
  deleted: z.literal(true),
  botId: botIdSchema,
});
