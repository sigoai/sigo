import { z } from "zod";

import { conversationIdSchema } from "./core-schemas.ts";

/** Where the title of a Side conversation came from. Only `first_words` gives way to a name by the Bot. */
export const BOT_CONVERSATION_TITLE_SOURCES = ["first_words", "bot", "owner"] as const;
export type BotConversationTitleSource = (typeof BOT_CONVERSATION_TITLE_SOURCES)[number];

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
}

export const botConversationSummarySchema: z.ZodType<BotConversationSummary> = z
  .object({
    id: conversationIdSchema,
    scope: z.enum(["main", "side"]),
    title: z.string().max(200),
    titleSource: z.enum(BOT_CONVERSATION_TITLE_SOURCES).nullable(),
    lastMessagePreview: z.string(),
    lastMessageSeq: z.number().int().nonnegative(),
    readSeq: z.number().int().nonnegative(),
    unread: z.boolean(),
    lastActivityAt: z.number().int().nonnegative(),
    archivedAt: z.number().int().nonnegative().nullable(),
  })
  .refine((conversation) =>
    conversation.scope === "side"
      ? conversation.titleSource !== null && conversation.title.length > 0
      : conversation.titleSource === null && conversation.archivedAt === null,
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
