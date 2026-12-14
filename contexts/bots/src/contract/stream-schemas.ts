import { z } from "zod";

import {
  botReplyPartSchema,
  botReplyPartIdSchema,
  botSummarySchema,
  type BotReplyPart,
  type BotSummary,
} from "./bot-summary-schemas.ts";
import { getBotResponseSchema, type GetBotResponse } from "./bot-wire-schemas.ts";
import {
  botConversationItemSchema,
  botDocumentSchema,
  type BotConversationItem,
  type BotDocument,
} from "./conversation-schemas.ts";
import { botIdSchema, requestedBotConversationVersion } from "./core-schemas.ts";
import { botDeliveryProofSchema, type BotDeliveryProof } from "./delivery.ts";
import { botModelReadinessSchema, type BotModelReadiness } from "./model-readiness-schemas.ts";
import {
  botDecisionCardViewSchema,
  botDelegatedAnswerSchema,
  botTaskSchema,
  type BotDecisionCardView,
  type BotDelegatedAnswer,
  type BotTask,
} from "./tasks.ts";

export interface BotStreamRequest {
  readonly botId?: string | undefined;
  readonly protocolVersion?: number | undefined;
}

export const botStreamRequestSchema: z.ZodType<BotStreamRequest> = z.object({
  botId: botIdSchema.optional(),
  protocolVersion: requestedBotConversationVersion,
});

const botPartEventTargetSchema = {
  revision: z.number().int().nonnegative(),
  botId: botIdSchema,
  turnId: z.string().min(1).max(128),
};

interface BotPartEventTarget {
  readonly revision: number;
  readonly botId: string;
  readonly turnId: string;
}

const botTurnFinishedStatuses = ["done", "stopped", "interrupted", "failed"] as const;

/** NDJSON stream events emitted by Host daemon `/api/bots/stream`. */
export type BotStreamEvent =
  | {
      readonly kind: "snapshot";
      readonly revision: number;
      readonly environmentId: string;
      readonly bots: readonly BotSummary[];
      readonly conversation?: GetBotResponse | undefined;
    }
  | {
      readonly kind: "bots_updated";
      readonly revision: number;
      readonly bots: readonly BotSummary[];
    }
  | {
      readonly kind: "conversation_item";
      readonly revision: number;
      readonly botId: string;
      readonly item: BotConversationItem;
    }
  | (BotPartEventTarget & {
      readonly kind: "part_started";
      readonly startedAt: number;
      readonly part: BotReplyPart;
    })
  | (BotPartEventTarget & {
      readonly kind: "part_delta";
      readonly partId: string;
      readonly offset: number;
      readonly delta: string;
    })
  | (BotPartEventTarget & {
      readonly kind: "part_reset";
      readonly partId: string;
    })
  | (BotPartEventTarget & {
      readonly kind: "part_completed";
      readonly part: BotReplyPart;
    })
  | {
      readonly kind: "turn_finished";
      readonly revision: number;
      readonly botId: string;
      readonly turnId: string;
      readonly status: (typeof botTurnFinishedStatuses)[number];
      readonly bot: BotSummary;
    }
  | {
      readonly kind: "documents_updated";
      readonly revision: number;
      readonly botId: string;
      readonly documents: readonly BotDocument[];
      readonly bot: BotSummary;
    }
  | {
      readonly kind: "task_updated";
      readonly revision: number;
      readonly botId: string;
      readonly task: BotTask;
      readonly bot: BotSummary;
    }
  | {
      readonly kind: "decision_card_updated";
      readonly revision: number;
      readonly botId: string;
      readonly card: BotDecisionCardView;
      readonly bot: BotSummary;
    }
  | {
      readonly kind: "delegated_answer_updated";
      readonly revision: number;
      readonly botId: string;
      readonly delegatedAnswer: BotDelegatedAnswer;
      readonly updatedItem?: BotConversationItem | undefined;
      readonly bot: BotSummary;
    }
  | {
      readonly kind: "proof_updated";
      readonly revision: number;
      readonly botId: string;
      readonly proof: BotDeliveryProof;
      readonly bot: BotSummary;
    }
  | {
      readonly kind: "model_readiness_updated";
      readonly revision: number;
      readonly botId: string;
      readonly modelReadiness: BotModelReadiness;
    }
  | {
      readonly kind: "bot_deleted";
      readonly revision: number;
      readonly botId: string;
    }
  | {
      readonly kind: "heartbeat";
      readonly revision: number;
      readonly at: number;
    };

export const botStreamEventSchema: z.ZodType<BotStreamEvent> = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("snapshot"),
    revision: z.number().int().nonnegative(),
    environmentId: z.string().min(1).max(128),
    bots: z.array(botSummarySchema),
    conversation: getBotResponseSchema.optional(),
  }),
  z.object({
    kind: z.literal("bots_updated"),
    revision: z.number().int().nonnegative(),
    bots: z.array(botSummarySchema),
  }),
  z.object({
    kind: z.literal("conversation_item"),
    revision: z.number().int().nonnegative(),
    botId: botIdSchema,
    item: botConversationItemSchema,
  }),
  z.object({
    kind: z.literal("part_started"),
    ...botPartEventTargetSchema,
    startedAt: z.number().int(),
    part: botReplyPartSchema,
  }),
  z.object({
    kind: z.literal("part_delta"),
    ...botPartEventTargetSchema,
    partId: botReplyPartIdSchema,
    offset: z.number().int().nonnegative(),
    delta: z.string().min(1),
  }),
  z.object({
    kind: z.literal("part_reset"),
    ...botPartEventTargetSchema,
    partId: botReplyPartIdSchema,
  }),
  z.object({
    kind: z.literal("part_completed"),
    ...botPartEventTargetSchema,
    part: botReplyPartSchema,
  }),
  z.object({
    kind: z.literal("turn_finished"),
    revision: z.number().int().nonnegative(),
    botId: botIdSchema,
    turnId: z.string().min(1).max(128),
    status: z.enum(botTurnFinishedStatuses),
    bot: botSummarySchema,
  }),
  z.object({
    kind: z.literal("documents_updated"),
    revision: z.number().int().nonnegative(),
    botId: botIdSchema,
    documents: z.array(botDocumentSchema),
    bot: botSummarySchema,
  }),
  z.object({
    kind: z.literal("task_updated"),
    revision: z.number().int().nonnegative(),
    botId: botIdSchema,
    task: botTaskSchema,
    bot: botSummarySchema,
  }),
  z.object({
    kind: z.literal("decision_card_updated"),
    revision: z.number().int().nonnegative(),
    botId: botIdSchema,
    card: botDecisionCardViewSchema,
    bot: botSummarySchema,
  }),
  z.object({
    kind: z.literal("delegated_answer_updated"),
    revision: z.number().int().nonnegative(),
    botId: botIdSchema,
    delegatedAnswer: botDelegatedAnswerSchema,
    updatedItem: botConversationItemSchema.optional(),
    bot: botSummarySchema,
  }),
  z.object({
    kind: z.literal("proof_updated"),
    revision: z.number().int().nonnegative(),
    botId: botIdSchema,
    proof: botDeliveryProofSchema,
    bot: botSummarySchema,
  }),
  z.object({
    kind: z.literal("model_readiness_updated"),
    revision: z.number().int().nonnegative(),
    botId: botIdSchema,
    modelReadiness: botModelReadinessSchema,
  }),
  z.object({
    kind: z.literal("bot_deleted"),
    revision: z.number().int().nonnegative(),
    botId: botIdSchema,
  }),
  z.object({
    kind: z.literal("heartbeat"),
    revision: z.number().int().nonnegative(),
    at: z.number().int(),
  }),
]);
