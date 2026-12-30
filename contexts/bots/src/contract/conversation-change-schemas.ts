import { z } from "zod";

import { botSummarySchema, type BotSummary } from "./bot-summary-schemas.ts";
import {
  botConversationSummarySchema,
  type BotConversationSummary,
} from "./conversation-list-schemas.ts";
import { botIdSchema, conversationIdSchema } from "./core-schemas.ts";

// What the owner does with a Side conversation (ADR-0116). Main, a Routine conversation and an
// Outside conversation refuse all three with `bot_conversation_not_side` and a sentence to show.

export interface BotConversationTarget {
  readonly botId: string;
  readonly conversationId: string;
}

export const botConversationTargetSchema: z.ZodType<BotConversationTarget> = z.object({
  botId: botIdSchema,
  conversationId: conversationIdSchema,
});

export interface RenameBotConversationRequest extends BotConversationTarget {
  /** A blank title keeps the one the conversation has. */
  readonly title: string;
}

export const renameBotConversationRequestSchema: z.ZodType<RenameBotConversationRequest> = z.object(
  { botId: botIdSchema, conversationId: conversationIdSchema, title: z.string().max(2_000) },
);

export interface ArchiveBotConversationResponse {
  readonly conversation: BotConversationSummary;
  /** The Bot no longer counts what is unread in the archived conversation. */
  readonly bot: BotSummary;
}

export const archiveBotConversationResponseSchema: z.ZodType<ArchiveBotConversationResponse> =
  z.object({ conversation: botConversationSummarySchema, bot: botSummarySchema });

export interface DeleteBotConversationResponse {
  /** False when the Bot had no such conversation any more. */
  readonly deleted: boolean;
  /** `Needs you` no longer counts the cards that went with the conversation. */
  readonly bot: BotSummary;
}

export const deleteBotConversationResponseSchema: z.ZodType<DeleteBotConversationResponse> =
  z.object({ deleted: z.boolean(), bot: botSummarySchema });
