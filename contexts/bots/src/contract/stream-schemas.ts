import { z } from "zod";

import {
  botReplyPartSchema,
  botReplyPartIdSchema,
  botSummarySchema,
  type BotReplyPart,
  type BotSummary,
} from "./bot-summary-schemas.ts";
import { botStreamSnapshotBotSchema, type BotStreamSnapshotBot } from "./bot-wire-schemas.ts";
import {
  botConversationSummarySchema,
  type BotConversationSummary,
} from "./conversation-list-schemas.ts";
import {
  botConversationItemSchema,
  botDocumentSchema,
  type BotConversationItem,
  type BotDocument,
} from "./conversation-schemas.ts";
import { botIdSchema, conversationIdSchema } from "./core-schemas.ts";
import { botModelReadinessSchema, type BotModelReadiness } from "./model-readiness-schemas.ts";
import { botDecisionCardViewSchema, type BotDecisionCardView } from "./tasks.ts";
import { waitingMessagesSchema, type WaitingMessages } from "./waiting-messages.ts";

const botPartEventTargetSchema = {
  revision: z.number().int().nonnegative(),
  botId: botIdSchema,
  conversationId: conversationIdSchema,
  turnId: z.string().min(1).max(128),
};

interface BotPartEventTarget {
  readonly revision: number;
  readonly botId: string;
  readonly conversationId: string;
  readonly turnId: string;
}

const botTurnFinishedStatuses = ["done", "stopped", "interrupted", "failed"] as const;

/** Events of one `StreamBots` subscription. */
export type BotStreamEvent =
  | {
      readonly kind: "snapshot";
      readonly revision: number;
      readonly environmentId: string;
      readonly bots: readonly BotSummary[];
      readonly conversation?: BotStreamSnapshotBot | undefined;
    }
  | {
      readonly kind: "bots_updated";
      readonly revision: number;
      readonly bots: readonly BotSummary[];
    }
  | {
      readonly kind: "conversation_item";
      readonly conversationId: string;
      readonly revision: number;
      readonly botId: string;
      readonly item: BotConversationItem;
    }
  | {
      /** What the list of the owner's conversations now shows of one of them. */
      readonly kind: "conversation_updated";
      readonly revision: number;
      readonly botId: string;
      readonly conversation: BotConversationSummary;
    }
  | {
      /** All that waits in one conversation now. */
      readonly kind: "message_waits_updated";
      readonly revision: number;
      readonly botId: string;
      readonly conversationId: string;
      readonly waits: readonly WaitingMessages[];
    }
  | {
      /** The owner deleted a Side conversation: its messages, its cards and its turn went with it. */
      readonly kind: "conversation_deleted";
      readonly revision: number;
      readonly botId: string;
      readonly conversationId: string;
      readonly bot: BotSummary;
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
      readonly conversationId: string;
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
      readonly kind: "decision_card_updated";
      readonly conversationId: string;
      readonly revision: number;
      readonly botId: string;
      readonly card: BotDecisionCardView;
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
    conversation: botStreamSnapshotBotSchema.optional(),
  }),
  z.object({
    kind: z.literal("bots_updated"),
    revision: z.number().int().nonnegative(),
    bots: z.array(botSummarySchema),
  }),
  z
    .object({
      kind: z.literal("conversation_item"),
      conversationId: conversationIdSchema,
      revision: z.number().int().nonnegative(),
      botId: botIdSchema,
      item: botConversationItemSchema,
    })
    .refine(
      (event) =>
        event.item.botId === event.botId && event.item.conversationId === event.conversationId,
    ),
  z.object({
    kind: z.literal("conversation_updated"),
    revision: z.number().int().nonnegative(),
    botId: botIdSchema,
    conversation: botConversationSummarySchema,
  }),
  z.object({
    kind: z.literal("message_waits_updated"),
    revision: z.number().int().nonnegative(),
    botId: botIdSchema,
    conversationId: conversationIdSchema,
    waits: z.array(waitingMessagesSchema),
  }),
  z.object({
    kind: z.literal("conversation_deleted"),
    revision: z.number().int().nonnegative(),
    botId: botIdSchema,
    conversationId: conversationIdSchema,
    bot: botSummarySchema,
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
    conversationId: conversationIdSchema,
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
  z
    .object({
      kind: z.literal("decision_card_updated"),
      conversationId: conversationIdSchema,
      revision: z.number().int().nonnegative(),
      botId: botIdSchema,
      card: botDecisionCardViewSchema,
      bot: botSummarySchema,
    })
    .refine(
      (event) =>
        event.card.botId === event.botId && event.card.conversationId === event.conversationId,
    ),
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
