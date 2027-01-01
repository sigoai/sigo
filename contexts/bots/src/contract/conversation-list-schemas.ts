import { z } from "zod";

import type { BotSummary } from "./bot-summary-schemas.ts";
import { BOT_CONVERSATION_NAME_LENGTH } from "./conversation-copy.ts";
import { conversationIdSchema } from "./core-schemas.ts";

/** Where the title of a Side conversation came from. Only `first_words` gives way to a name by the Bot. */
export const BOT_CONVERSATION_TITLE_SOURCES = ["first_words", "bot", "owner"] as const;
export type BotConversationTitleSource = (typeof BOT_CONVERSATION_TITLE_SOURCES)[number];

/**
 * What a turn waits for while the three slots that every conversation but Main shares are taken
 * (ADR-0116): the turns that hold them, each in another conversation.
 */
export interface BotTurnWait {
  /** The turn that waits. The message that started it names the same turn. */
  readonly turnId: string;
  /** How many hold a slot in a conversation with the owner: a Side or a Routine conversation. */
  readonly busyOwnerConversations: number;
  /** How many hold a slot in an Outside conversation. */
  readonly busyOutsideConversations: number;
}

export const botTurnWaitSchema: z.ZodType<BotTurnWait> = z
  .object({
    turnId: z.string().min(1).max(128),
    busyOwnerConversations: z.number().int().nonnegative(),
    busyOutsideConversations: z.number().int().nonnegative(),
  })
  .refine((wait) => wait.busyOwnerConversations + wait.busyOutsideConversations > 0);

/** One conversation of a Bot with its owner as a list shows it: Main or a Side conversation. */
export interface BotConversationSummary {
  readonly id: string;
  readonly scope: "main" | "side";
  /** Empty for Main. */
  readonly title: string;
  readonly titleSource: BotConversationTitleSource | null;
  readonly lastMessagePreview: string;
  readonly lastMessageSeq: number;
  readonly readSeq: number;
  /** Whether this conversation holds a message that its owner did not read. */
  readonly unread: boolean;
  /** When its last message was stored. */
  readonly lastActivityAt: number;
  /** When the owner archived it. A new message clears it. */
  readonly archivedAt: number | null;
  /** The turn of this conversation that waits for a shared slot. Absent while none does. */
  readonly waitingTurn?: BotTurnWait | undefined;
  /** Its older messages could not be summed up. They are all still there, and the next try may work. */
  readonly summaryFailed?: boolean | undefined;
}

export const botConversationSummarySchema: z.ZodType<BotConversationSummary> = z
  .object({
    id: conversationIdSchema,
    scope: z.enum(["main", "side"]),
    title: z.string().max(BOT_CONVERSATION_NAME_LENGTH),
    titleSource: z.enum(BOT_CONVERSATION_TITLE_SOURCES).nullable(),
    lastMessagePreview: z.string(),
    lastMessageSeq: z.number().int().nonnegative(),
    readSeq: z.number().int().nonnegative(),
    unread: z.boolean(),
    lastActivityAt: z.number().int().nonnegative(),
    archivedAt: z.number().int().nonnegative().nullable(),
    waitingTurn: botTurnWaitSchema.optional(),
    summaryFailed: z.boolean().optional(),
  })
  .refine((conversation) =>
    conversation.scope === "side"
      ? conversation.titleSource !== null && conversation.title.length > 0
      : // Main has a slot of its own.
        conversation.titleSource === null &&
        conversation.archivedAt === null &&
        conversation.waitingTurn === undefined,
  );

/** Exactly one Main conversation, and it comes first. */
export const botConversationListSchema: z.ZodType<readonly BotConversationSummary[]> = z
  .array(botConversationSummarySchema)
  .refine(
    (conversations) =>
      conversations[0]?.scope === "main" &&
      conversations.filter(({ scope }) => scope === "main").length === 1 &&
      new Set(conversations.map(({ id }) => id)).size === conversations.length,
  );

export interface ListBotConversationsResponse {
  readonly conversations: readonly BotConversationSummary[];
}

export const listBotConversationsResponseSchema: z.ZodType<ListBotConversationsResponse> = z.object(
  { conversations: botConversationListSchema },
);

function listRank(conversation: BotConversationSummary): number {
  if (conversation.scope === "main") return 0;
  return conversation.archivedAt === null ? 1 : 2;
}

/**
 * The order of the list: Main first, then the Side conversations by their last message, the
 * archived ones at the end.
 */
export function sortBotConversations(
  conversations: readonly BotConversationSummary[],
): readonly BotConversationSummary[] {
  return conversations.toSorted(
    (a, b) =>
      listRank(a) - listRank(b) ||
      b.lastActivityAt - a.lastActivityAt ||
      (a.id < b.id ? -1 : Number(a.id > b.id)),
  );
}

/** Puts a conversation that changed into the list, in its place. */
export function upsertBotConversation(
  conversations: readonly BotConversationSummary[],
  changed: BotConversationSummary,
): readonly BotConversationSummary[] {
  return sortBotConversations([...conversations.filter(({ id }) => id !== changed.id), changed]);
}

/**
 * Main as a list shows it, from what the Bot says of its own Main conversation. The Bot counts
 * its last message and what was read of it in Main only; its `unread` covers every conversation.
 */
export function mainConversationSummary(bot: BotSummary): BotConversationSummary {
  return {
    id: bot.ownerConversationId,
    scope: "main",
    title: "",
    titleSource: null,
    lastMessagePreview: bot.lastMessagePreview,
    lastMessageSeq: bot.lastMessageSeq,
    readSeq: bot.readSeq,
    unread: bot.lastMessageSeq > bot.readSeq,
    lastActivityAt: bot.lastActivityAt,
    archivedAt: null,
  };
}
