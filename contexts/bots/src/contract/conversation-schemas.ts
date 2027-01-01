import { z } from "zod";

import {
  botAttachmentSchema,
  skippedAttachmentSchema,
  type BotAttachment,
  type SkippedAttachment,
} from "./attachments.ts";
import {
  botActivityEntrySchema,
  botReplyPartSchema,
  type BotActivityEntry,
  type BotReplyPart,
} from "./bot-summary-schemas.ts";
import {
  botDocumentKindSchema,
  botIdSchema,
  conversationIdSchema,
  type BotDocumentKind,
} from "./core-schemas.ts";
import { messageSourceSchema, type MessageSource } from "./message-source.ts";

/** Normalized item in a Bot conversation or Outside conversation (persisted in `bot_conversation_items`). */
export type BotConversationItem =
  | {
      readonly kind: "user_message";
      readonly id: string;
      readonly botId: string;
      readonly conversationId: string;
      readonly seq: number;
      readonly turnId: string;
      /** The operation that sent it, for a message that a device of the owner sent since protocol 14. */
      readonly operationId?: string | undefined;
      readonly text: string;
      readonly source: MessageSource;
      readonly speaker?: string | undefined;
      readonly quote?: string | undefined;
      readonly attachments?: readonly BotAttachment[] | undefined;
      readonly skippedAttachments?: readonly SkippedAttachment[] | undefined;
      readonly steered?: boolean | undefined;
      /** Its turn has not started. When it does, or when the turn that runs takes it in, it gets another `seq`. */
      readonly waits?: boolean | undefined;
      /** It was sent to the model of the turn that runs, so its words are fixed. */
      readonly joining?: boolean | undefined;
      readonly replyToCardId?: string | undefined;
      readonly replyToTitle?: string | undefined;
      /** When the owner last changed it while it waited. The newer one of two copies counts. */
      readonly changedAt?: number | undefined;
      readonly createdAt: number;
    }
  | {
      /** A message that the owner took back while it waited. No model reads it, and it can come back. */
      readonly kind: "canceled_message";
      readonly id: string;
      readonly botId: string;
      readonly conversationId: string;
      readonly seq: number;
      readonly turnId: string;
      readonly operationId?: string | undefined;
      readonly text: string;
      readonly source: MessageSource;
      readonly quote?: string | undefined;
      readonly attachments?: readonly BotAttachment[] | undefined;
      readonly skippedAttachments?: readonly SkippedAttachment[] | undefined;
      readonly steered?: boolean | undefined;
      readonly replyToCardId?: string | undefined;
      readonly replyToTitle?: string | undefined;
      readonly changedAt?: number | undefined;
      readonly createdAt: number;
    }
  | {
      readonly kind: "assistant_message";
      readonly id: string;
      readonly botId: string;
      readonly conversationId: string;
      readonly seq: number;
      readonly turnId: string;
      readonly parts: readonly BotReplyPart[];
      readonly attachments?: readonly BotAttachment[] | undefined;
      readonly skippedAttachments?: readonly SkippedAttachment[] | undefined;
      readonly durationMs?: number | undefined;
      readonly createdAt: number;
    }
  | {
      readonly kind: "activity_summary";
      readonly id: string;
      readonly botId: string;
      readonly conversationId: string;
      readonly seq: number;
      readonly turnId: string;
      readonly label: string;
      readonly durationMs: number;
      readonly entries: readonly BotActivityEntry[];
      readonly createdAt: number;
    }
  | {
      readonly kind: "system_notice";
      readonly id: string;
      readonly botId: string;
      readonly conversationId: string;
      readonly seq: number;
      readonly code: "created" | "paused" | "resumed" | "migrated" | "stopped" | "context_reset";
      readonly text: string;
      readonly createdAt: number;
    }
  | {
      readonly kind: "decision_card";
      readonly id: string;
      readonly botId: string;
      readonly conversationId: string;
      readonly seq: number;
      readonly cardId: string;
      readonly createdAt: number;
    }
  /** What the result of a Task says, where the owner asked for the Task. */
  | {
      readonly kind: "task_result";
      readonly id: string;
      readonly botId: string;
      readonly conversationId: string;
      readonly seq: number;
      readonly taskId: string;
      readonly title: string;
      readonly revision: number;
      readonly text: string;
      readonly createdAt: number;
    };

/** What the owner said, also when they took it back while it waited. */
export type OwnerMessageItem = Extract<
  BotConversationItem,
  { readonly kind: "user_message" | "canceled_message" }
>;

export const botConversationItemSchema: z.ZodType<BotConversationItem> = z.discriminatedUnion(
  "kind",
  [
    z.object({
      kind: z.literal("user_message"),
      id: z.string().min(1).max(128),
      botId: botIdSchema,
      conversationId: conversationIdSchema,
      seq: z.number().int().positive(),
      turnId: z.string().min(1).max(128),
      operationId: z.string().min(1).max(128).optional(),
      text: z.string(),
      source: messageSourceSchema,
      speaker: z.string().min(1).optional(),
      quote: z.string().optional(),
      attachments: z.array(botAttachmentSchema).optional(),
      skippedAttachments: z.array(skippedAttachmentSchema).optional(),
      steered: z.boolean().optional(),
      waits: z.boolean().optional(),
      joining: z.boolean().optional(),
      replyToCardId: z.string().min(1).max(128).optional(),
      replyToTitle: z.string().max(200).optional(),
      changedAt: z.number().int().optional(),
      createdAt: z.number().int(),
    }),
    z.object({
      kind: z.literal("canceled_message"),
      id: z.string().min(1).max(128),
      botId: botIdSchema,
      conversationId: conversationIdSchema,
      seq: z.number().int().positive(),
      turnId: z.string().min(1).max(128),
      operationId: z.string().min(1).max(128).optional(),
      text: z.string(),
      source: messageSourceSchema,
      quote: z.string().optional(),
      attachments: z.array(botAttachmentSchema).optional(),
      skippedAttachments: z.array(skippedAttachmentSchema).optional(),
      steered: z.boolean().optional(),
      replyToCardId: z.string().min(1).max(128).optional(),
      replyToTitle: z.string().max(200).optional(),
      changedAt: z.number().int().optional(),
      createdAt: z.number().int(),
    }),
    z.object({
      kind: z.literal("assistant_message"),
      id: z.string().min(1).max(128),
      botId: botIdSchema,
      conversationId: conversationIdSchema,
      seq: z.number().int().positive(),
      turnId: z.string().min(1).max(128),
      parts: z.array(botReplyPartSchema),
      attachments: z.array(botAttachmentSchema).optional(),
      skippedAttachments: z.array(skippedAttachmentSchema).optional(),
      durationMs: z.number().int().nonnegative().optional(),
      createdAt: z.number().int(),
    }),
    z.object({
      kind: z.literal("activity_summary"),
      id: z.string().min(1).max(128),
      botId: botIdSchema,
      conversationId: conversationIdSchema,
      seq: z.number().int().positive(),
      turnId: z.string().min(1).max(128),
      label: z.string().min(1).max(120),
      durationMs: z.number().int().nonnegative(),
      entries: z.array(botActivityEntrySchema),
      createdAt: z.number().int(),
    }),
    z.object({
      kind: z.literal("system_notice"),
      id: z.string().min(1).max(128),
      botId: botIdSchema,
      conversationId: conversationIdSchema,
      seq: z.number().int().positive(),
      code: z.enum(["created", "paused", "resumed", "migrated", "stopped", "context_reset"]),
      text: z.string().min(1).max(400),
      createdAt: z.number().int(),
    }),
    z.object({
      kind: z.literal("decision_card"),
      id: z.string().min(1).max(128),
      botId: botIdSchema,
      conversationId: conversationIdSchema,
      seq: z.number().int().positive(),
      cardId: z.string().min(1).max(128),
      createdAt: z.number().int(),
    }),
    z.object({
      kind: z.literal("task_result"),
      id: z.string().min(1).max(128),
      botId: botIdSchema,
      conversationId: conversationIdSchema,
      seq: z.number().int().positive(),
      taskId: z.string().min(1).max(128),
      title: z.string(),
      revision: z.number().int().positive(),
      text: z.string().min(1),
      createdAt: z.number().int(),
    }),
  ],
);

/** Maximum character length for `SOUL.md` and `MEMORY.md` Bot documents. */
export const MAX_BOT_DOCUMENT_CHARS = 256_000;

/**
 * Terminal states of a Bot turn (ADR-0057): every turn leaves `running` for one of these.
 * `failed` = the Bot model could not answer; `interrupted` = Host daemon restarted mid-turn;
 * `unanswered` = superseded by steering or nothing to answer; `aborted` = stopped on purpose.
 */
export const BOT_TURN_TERMINAL_STATUSES = [
  "done",
  "failed",
  "interrupted",
  "unanswered",
  "aborted",
] as const;
export type BotTurnTerminalStatus = (typeof BOT_TURN_TERMINAL_STATUSES)[number];

/** Editable Bot document (`SOUL.md` or `MEMORY.md`) stored on disk inside the Bot directory. */
export interface BotDocument {
  readonly kind: BotDocumentKind;
  readonly fileName: "SOUL.md" | "MEMORY.md";
  readonly content: string;
  readonly updatedAt: number;
  readonly updatedBy: "user" | "bot";
  /** Changes of the Bot, by the id of their receipt, that can be undone now. Only Memory has any. */
  readonly undoableChanges: readonly string[];
  readonly undoneChanges: readonly string[];
}

export const botDocumentSchema: z.ZodType<BotDocument> = z.object({
  kind: botDocumentKindSchema,
  fileName: z.enum(["SOUL.md", "MEMORY.md"]),
  content: z.string().max(MAX_BOT_DOCUMENT_CHARS),
  updatedAt: z.number().int(),
  updatedBy: z.enum(["user", "bot"]),
  undoableChanges: z.array(z.string()).readonly(),
  undoneChanges: z.array(z.string()).readonly(),
});

/** Snapshot of an in-flight BotTurn while streaming. */
export interface ActiveBotTurn {
  readonly conversationId: string;
  readonly turnId: string;
  readonly startedAt: number;
  readonly parts: readonly BotReplyPart[];
}

export const activeBotTurnSchema: z.ZodType<ActiveBotTurn> = z.object({
  conversationId: conversationIdSchema,
  turnId: z.string().min(1).max(128),
  startedAt: z.number().int(),
  parts: z.array(botReplyPartSchema),
});
