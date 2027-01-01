import { z } from "zod";

import { MAX_MESSAGE_ATTACHMENTS, type BotAttachment } from "./attachments.ts";
import { botSummarySchema, type BotSummary } from "./bot-summary-schemas.ts";
import {
  botConversationListSchema,
  type BotConversationSummary,
} from "./conversation-list-schemas.ts";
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
  conversationIdSchema,
  botPresetIdSchema,
  botRuntimeTargetSchema,
  requestedBotConversationVersion,
  type BotAgentDriver,
  type BotDocumentKind,
  type BotRuntimeTarget,
} from "./core-schemas.ts";
// ---- Request & Response Wire Schemas ----
import { botMessageWaitSchema, type BotMessageWait } from "./message-waits.ts";
import { botModelReadinessSchema, type BotModelReadiness } from "./model-readiness-schemas.ts";
import { type BotAvatar, type BotPresetId } from "./presets.ts";
import { botDecisionCardViewSchema, type BotDecisionCardView } from "./tasks.ts";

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

export interface OutsideConversation {
  readonly id: string;
  readonly title: string;
  readonly sourceLabel: string;
  readonly lastActivityAt: number;
  readonly working: boolean;
  readonly ended: boolean;
}

export const outsideConversationFields: {
  id: z.ZodString;
  title: z.ZodString;
  sourceLabel: z.ZodString;
  lastActivityAt: z.ZodNumber;
  working: z.ZodBoolean;
  ended: z.ZodBoolean;
} = {
  id: conversationIdSchema,
  title: z.string().min(1),
  sourceLabel: z.string().min(1),
  lastActivityAt: z.number().int(),
  working: z.boolean(),
  ended: z.boolean(),
};

/** What `GetBotConversation` reads of one Bot conversation of any kind. */
export interface BotConversationTranscript {
  readonly items: readonly BotConversationItem[];
  readonly activeTurn: ActiveBotTurn | null;
  readonly compactedThroughSeq: number;
  /** What waits for a model or for the owner. */
  readonly waits?: readonly BotMessageWait[] | undefined;
}

export const botConversationTranscriptSchema: z.ZodType<BotConversationTranscript> = z.object({
  items: z.array(botConversationItemSchema),
  activeTurn: activeBotTurnSchema.nullable(),
  compactedThroughSeq: z.number().int().nonnegative(),
  waits: z.array(botMessageWaitSchema).optional(),
});

export interface RoutineWindow {
  readonly scope: "routine";
  readonly id: string;
  readonly hitId: string;
  readonly routineId: string;
  readonly turnId: string;
  readonly webhookVerified: boolean | null;
  readonly readSeq: number;
  readonly compactedThroughSeq: number;
  readonly items: readonly BotConversationItem[];
}

/** A Bot without the content of its conversations: `GetBotConversation` reads each of them. */
export interface GetBotResponse {
  readonly routineConversations?: readonly RoutineWindow[];
  readonly outsideConversations: readonly OutsideConversation[];
  readonly bot: BotSummary;
  readonly documents: readonly BotDocument[];
  readonly decisionCards: readonly BotDecisionCardView[];
  /** Absent only when the Bot runtime has no Model readiness source (tests without model access). */
  readonly modelReadiness?: BotModelReadiness | undefined;
}

/** The Bot that a `StreamBots` subscription names, as its snapshot carries it. */
export interface BotStreamSnapshotBot extends GetBotResponse {
  /** Every turn that runs for the Bot. Each names its conversation, and the part events that follow change it. */
  readonly activeTurns: readonly ActiveBotTurn[];
  /** Main and the Side conversations as a list shows them. `conversation_updated` follows each change. */
  readonly conversations: readonly BotConversationSummary[];
}

export function hasOwnerItems(value: Pick<CreateBotResponse, "bot" | "items">): boolean {
  return value.items.every(
    (item) => item.botId === value.bot.id && item.conversationId === value.bot.ownerConversationId,
  );
}

export const createBotResponseSchema: z.ZodType<CreateBotResponse> = z
  .object({
    bot: botSummarySchema,
    items: z.array(botConversationItemSchema),
    documents: z.array(botDocumentSchema),
    modelReadiness: botModelReadinessSchema.optional(),
  })
  .refine(hasOwnerItems);

const getBotResponseFields = {
  outsideConversations: z.array(z.object(outsideConversationFields)),
  bot: botSummarySchema,
  documents: z.array(botDocumentSchema),
  decisionCards: z.array(botDecisionCardViewSchema),
  modelReadiness: botModelReadinessSchema.optional(),
};

function ownsItsParts(value: GetBotResponse): boolean {
  return (
    value.decisionCards.every((card) => card.botId === value.bot.id) &&
    value.outsideConversations.every((outside) => outside.id !== value.bot.ownerConversationId)
  );
}

export const getBotResponseSchema: z.ZodType<GetBotResponse> = z
  .object(getBotResponseFields)
  .refine(ownsItsParts);

export const botStreamSnapshotBotSchema: z.ZodType<BotStreamSnapshotBot> = z
  .object({
    ...getBotResponseFields,
    activeTurns: z.array(activeBotTurnSchema),
    conversations: botConversationListSchema,
  })
  .refine(
    (value) =>
      ownsItsParts(value) &&
      value.conversations[0]?.id === value.bot.ownerConversationId &&
      new Set(value.activeTurns.map((turn) => turn.conversationId)).size ===
        value.activeTurns.length,
  );

export interface SendBotMessageRequest {
  readonly conversationId: string;
  readonly botId: string;
  readonly text: string;
  readonly operationId: string;
  /** Optional untrusted external source label (e.g., `"github:issue"`, `"webhook:sentry"`): wraps text in randomized nonce fence and marks turn tainted. */
  readonly untrustedSource?: string | undefined;
  /**
   * The message is the first of a Side conversation: `conversationId` is an ID that this client
   * made, and the conversation is stored together with the message. Sent again with the same
   * `operationId`, it is the same message in the conversation that it created.
   */
  readonly opensConversation?: boolean | undefined;
  /** Staged with `putBotAttachment` for this conversation, in the order of the message. */
  readonly attachmentIds?: readonly string[] | undefined;
  /** When the owner last said that they want it, for one that waited on this device. */
  readonly wantedAt?: number | undefined;
}

/** What the owner writes in a conversation: words, Attachments that are staged for it, or both. */
export interface BotMessageInput {
  readonly text: string;
  readonly attachments?: readonly BotAttachment[] | undefined;
}

export const sendBotMessageRequestSchema: z.ZodType<SendBotMessageRequest> = z
  .object({
    conversationId: conversationIdSchema,
    botId: botIdSchema,
    text: z.string().trim().max(32_000),
    operationId: z.string().min(1).max(128),
    untrustedSource: z.string().trim().min(1).max(160).optional(),
    opensConversation: z.boolean().optional(),
    attachmentIds: z.array(z.string().min(1).max(64)).max(MAX_MESSAGE_ATTACHMENTS).optional(),
    wantedAt: z.number().int().optional(),
  })
  .refine(({ text, attachmentIds }) => text.length > 0 || (attachmentIds?.length ?? 0) > 0);

export interface PutBotAttachmentRequest {
  readonly botId: string;
  readonly conversationId: string;
  /** Made up once for each Attachment. A repeat stores nothing new. */
  readonly operationId: string;
  /** Can be empty, as for a pasted picture. */
  readonly name: string;
  readonly data: Uint8Array;
}

export interface ReadBotAttachmentRequest {
  readonly botId: string;
  readonly conversationId: string;
  readonly attachmentId: string;
  /** Only an image has a preview. */
  readonly form: "preview" | "original";
}

export interface RemoveBotAttachmentRequest {
  readonly botId: string;
  readonly conversationId: string;
  readonly attachmentId: string;
}

export interface BotAttachmentData {
  readonly data: Uint8Array;
  readonly mediaType: string;
}

export interface SendBotMessageResponse {
  readonly conversationId: string;
  readonly bot: BotSummary;
  readonly turnId: string;
  readonly userItem: BotConversationItem;
  readonly steered: boolean;
}

export const sendBotMessageResponseSchema: z.ZodType<SendBotMessageResponse> = z
  .object({
    conversationId: conversationIdSchema,
    bot: botSummarySchema,
    turnId: z.string().min(1).max(128),
    userItem: botConversationItemSchema,
    steered: z.boolean(),
  })
  .refine(
    ({ bot, userItem, conversationId }) =>
      userItem.botId === bot.id &&
      userItem.conversationId === conversationId &&
      userItem.kind === "user_message",
  );

export interface StopBotTurnRequest {
  readonly conversationId: string;
  readonly botId: string;
  readonly turnId: string;
}

export const stopBotTurnRequestSchema: z.ZodType<StopBotTurnRequest> = z.object({
  conversationId: conversationIdSchema,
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
  readonly conversationId: string;
  readonly botId: string;
  readonly readSeq: number;
}

export const markBotReadRequestSchema: z.ZodType<MarkBotReadRequest> = z.object({
  conversationId: conversationIdSchema,
  botId: botIdSchema,
  readSeq: z.number().int().nonnegative(),
});

export interface MarkBotReadResponse {
  readonly bot: BotSummary;
}

export const markBotReadResponseSchema: z.ZodType<MarkBotReadResponse> = z.object({
  bot: botSummarySchema,
});

/** What can be changed about a Bot itself, one thing at a time. */
export type BotChange =
  | { readonly action: "pause" | "resume" }
  | { readonly action: "rename"; readonly name: string }
  | { readonly action: "change_avatar"; readonly avatar: BotAvatar };

export type UpdateBotRequest = { readonly botId: string } & BotChange;

export const updateBotRequestSchema: z.ZodType<UpdateBotRequest> = z.discriminatedUnion("action", [
  z.object({ botId: botIdSchema, action: z.enum(["pause", "resume"]) }),
  z.object({
    botId: botIdSchema,
    action: z.literal("rename"),
    name: z.string().trim().min(1).max(80),
  }),
  z.object({
    botId: botIdSchema,
    action: z.literal("change_avatar"),
    avatar: botAvatarSchema,
  }),
]);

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
