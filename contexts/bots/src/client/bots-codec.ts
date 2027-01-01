import {
  BotAttachmentRemovedReason,
  SkippedBotAttachmentReason,
  type BotAttachment as ProtoBotAttachment,
  type PutBotAttachmentResponse as ProtoPutBotAttachmentResponse,
  type BotConversationItem as ProtoBotConversationItem,
  type BotConversationSummary as ProtoBotConversationSummary,
  type BotDocument as ProtoBotDocument,
  type BotMessageWait as ProtoBotMessageWait,
  type BotSummary as ProtoBotSummary,
  type AnswerDecisionCardResponse as ProtoAnswerDecisionCardResponse,
  type CreateBotResponse as ProtoCreateBotResponse,
  type DeleteBotResponse as ProtoDeleteBotResponse,
  type GetBotDocumentResponse as ProtoGetBotDocumentResponse,
  type GetBotResponse as ProtoGetBotResponse,
  type ListBotsResponse as ProtoListBotsResponse,
  type MarkBotReadResponse as ProtoMarkBotReadResponse,
  type ReplyDecisionCardResponse as ProtoReplyDecisionCardResponse,
  type SaveBotDocumentResponse as ProtoSaveBotDocumentResponse,
  type UndoBotMemoryChangeResponse as ProtoUndoBotMemoryChangeResponse,
  type SendBotMessageResponse as ProtoSendBotMessageResponse,
  type StopBotTurnResponse as ProtoStopBotTurnResponse,
  type StreamBotsResponse,
  type UpdateBotResponse as ProtoUpdateBotResponse,
} from "@sigo/daemon-protocol";

import {
  answerDecisionCardResponseSchema,
  botAttachmentSchema,
  botConversationItemSchema,
  botConversationSummarySchema,
  botDecisionCardViewSchema,
  botDocumentSchema,
  botModelReadinessSchema,
  botStreamEventSchema,
  botSummarySchema,
  getBotResponseSchema,
  createBotResponseSchema,
  sendBotMessageResponseSchema,
  stopBotTurnResponseSchema,
  botMessageWaitSchema,
  type AnswerDecisionCardResponse,
  type BotAttachment,
  type BotConversationItem,
  type BotConversationSummary,
  type BotDocument,
  type BotStreamEvent,
  type BotSummary,
  type CreateBotResponse,
  type DeleteBotResponse,
  type GetBotDocumentResponse,
  type GetBotResponse,
  type ListBotsResponse,
  type MarkBotReadResponse,
  type ReplyDecisionCardResponse,
  type SaveBotDocumentResponse,
  type SendBotMessageResponse,
  type StopBotTurnResponse,
  type UpdateBotResponse,
  type BotMessageWait,
} from "../contract.ts";
import {
  BotConversationError,
  requireBotConversationVersion,
} from "./bot-conversation-protocol.ts";

function parseJsonOrUndefined(raw: string): unknown {
  if (!raw || raw.trim().length === 0) return undefined;
  return JSON.parse(raw) as unknown;
}

export function decodeBotSummary(proto: ProtoBotSummary): BotSummary {
  return botSummarySchema.parse({
    id: proto.id,
    ownerConversationId: proto.ownerConversationId,
    ownerConversationScope: proto.ownerConversationScope,
    environmentId: proto.environmentId,
    name: proto.name,
    preset: proto.preset,
    avatar: {
      seed: proto.avatar?.seed ?? 1,
      tone: proto.avatar?.tone ?? 1,
    },
    responsibility: proto.responsibility,
    runtime: proto.runtime,
    agentDriver: proto.agentDriver,
    status: proto.status,
    createdAt: proto.createdAt,
    updatedAt: proto.updatedAt,
    lastActivityAt: proto.lastActivityAt,
    lastMessagePreview: proto.lastMessagePreview,
    lastMessageSeq: proto.lastMessageSeq,
    readSeq: proto.readSeq,
    unread: proto.unread,
    needsYouCount: proto.needsYouCount,
    inProgressCount: proto.inProgressCount,
    pausedAt: proto.hasPausedAt ? proto.pausedAt : null,
    soulUpdatedAt: proto.soulUpdatedAt,
    soulUpdatedBy: proto.soulUpdatedBy,
    memoryUpdatedAt: proto.memoryUpdatedAt,
    memoryUpdatedBy: proto.memoryUpdatedBy,
    memoryNoteCount: proto.memoryNoteCount,
    autonomyLevel: proto.autonomyLevel,
    guardrails: proto.guardrails.map((rule) => ({
      id: rule.id,
      label: rule.label,
      description: rule.description,
      enabled: rule.enabled,
      nonDelegable: rule.nonDelegable,
      ...(rule.pattern.length > 0 && { pattern: rule.pattern }),
    })),
  });
}

export function decodeBotConversationSummary(
  proto: ProtoBotConversationSummary,
): BotConversationSummary {
  return botConversationSummarySchema.parse({
    id: proto.id,
    scope: proto.scope,
    title: proto.title,
    titleSource: proto.titleSource || null,
    lastMessagePreview: proto.lastMessagePreview,
    lastMessageSeq: proto.lastMessageSeq,
    readSeq: proto.readSeq,
    unread: proto.unread,
    lastActivityAt: proto.lastActivityAt,
    archivedAt: proto.archivedAt ?? null,
    ...(proto.waitingTurn && { waitingTurn: proto.waitingTurn }),
    ...(proto.summaryFailed && { summaryFailed: true }),
  });
}

export function decodeBotDocument(proto: ProtoBotDocument): BotDocument {
  return botDocumentSchema.parse({
    kind: proto.kind,
    fileName: proto.fileName,
    content: proto.content,
    updatedAt: proto.updatedAt,
    updatedBy: proto.updatedBy,
    undoableChanges: proto.undoableChanges,
    undoneChanges: proto.undoneChanges,
  });
}

const REMOVED_REASONS: Record<BotAttachmentRemovedReason, string | undefined> = {
  [BotAttachmentRemovedReason.BY_OWNER]: "by_owner",
  [BotAttachmentRemovedReason.NO_ROOM]: "no_room",
  [BotAttachmentRemovedReason.NOT_MOVED]: "not_moved",
  [BotAttachmentRemovedReason.UNSPECIFIED]: undefined,
};

const SKIPPED_REASONS: Record<SkippedBotAttachmentReason, string | undefined> = {
  [SkippedBotAttachmentReason.NOT_ACCEPTED]: "not_accepted",
  [SkippedBotAttachmentReason.TOO_LARGE]: "too_large",
  [SkippedBotAttachmentReason.TOO_MANY]: "too_many",
  [SkippedBotAttachmentReason.NOT_DOWNLOADED]: "not_downloaded",
  [SkippedBotAttachmentReason.NOT_PERMITTED]: "not_permitted",
  [SkippedBotAttachmentReason.NOT_SAVED]: "not_saved",
  [SkippedBotAttachmentReason.NO_ROOM]: "no_room",
  [SkippedBotAttachmentReason.UNSPECIFIED]: undefined,
};

function attachmentBytes({ bytes }: ProtoBotAttachment): unknown {
  switch (bytes.case) {
    case "kept":
      return { state: "kept" };
    case "awaited":
      return { state: "awaited", ...bytes.value };
    case "removed":
      return { state: "removed", reason: REMOVED_REASONS[bytes.value.reason] };
    case undefined:
      return undefined;
  }
}

export function decodeBotAttachment(proto: ProtoBotAttachment): BotAttachment {
  return botAttachmentSchema.parse({
    id: proto.id,
    name: proto.name,
    mediaType: proto.mediaType,
    size: proto.size,
    kind: proto.kind.case && { type: proto.kind.case, ...proto.kind.value },
    bytes: attachmentBytes(proto),
    quoted: proto.quoted,
  });
}

export function decodePutBotAttachmentResponse(
  proto: ProtoPutBotAttachmentResponse,
): BotAttachment {
  if (!proto.attachment) throw new BotConversationError("invalid_response");
  return decodeBotAttachment(proto.attachment);
}

export function decodeBotConversationItem(proto: ProtoBotConversationItem): BotConversationItem {
  const payload: unknown = JSON.parse(proto.payloadJson);
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new BotConversationError("invalid_response");
  }
  return botConversationItemSchema.parse({
    ...payload,
    id: proto.id,
    botId: proto.botId,
    conversationId: proto.conversationId,
    seq: proto.seq,
    createdAt: proto.createdAt,
    kind: proto.kind,
    ...(proto.waits && { waits: true }),
    ...(proto.joining && { joining: true }),
    ...(proto.attachments.length > 0 && {
      attachments: proto.attachments.map(decodeBotAttachment),
    }),
    ...(proto.skippedAttachments.length > 0 && {
      skippedAttachments: proto.skippedAttachments.map(({ name, reason }) => ({
        name,
        reason: SKIPPED_REASONS[reason],
      })),
    }),
  });
}

export function decodeListBotsResponse(proto: ProtoListBotsResponse): ListBotsResponse {
  return {
    environmentId: proto.environmentId,
    revision: proto.revision,
    bots: proto.bots.map(decodeBotSummary),
  };
}

export function decodeCreateBotResponse(proto: ProtoCreateBotResponse): CreateBotResponse {
  if (!proto.bot) {
    throw new BotConversationError("invalid_response");
  }
  const rawReadiness = parseJsonOrUndefined(proto.modelReadinessJson);
  return createBotResponseSchema.parse({
    bot: decodeBotSummary(proto.bot),
    items: proto.items.map(decodeBotConversationItem),
    documents: proto.documents.map(decodeBotDocument),
    ...(rawReadiness !== undefined && {
      modelReadiness: botModelReadinessSchema.parse(rawReadiness),
    }),
  });
}

export function decodeGetBotResponse(proto: ProtoGetBotResponse): GetBotResponse {
  requireBotConversationVersion(proto, "protocolVersion");
  if (!proto.bot) {
    throw new BotConversationError("invalid_response");
  }
  const decisionCards = proto.decisionCardsJson.map((raw) => JSON.parse(raw) as unknown);
  const rawReadiness = parseJsonOrUndefined(proto.modelReadinessJson);
  return getBotResponseSchema.parse({
    outsideConversations: proto.outsideConversations,
    bot: decodeBotSummary(proto.bot),
    documents: proto.documents.map(decodeBotDocument),
    decisionCards,
    ...(rawReadiness !== undefined && {
      modelReadiness: botModelReadinessSchema.parse(rawReadiness),
    }),
  });
}

export function decodeUpdateBotResponse(proto: ProtoUpdateBotResponse): UpdateBotResponse {
  if (!proto.bot) {
    throw new BotConversationError("invalid_response");
  }
  return {
    bot: decodeBotSummary(proto.bot),
  };
}

export function decodeDeleteBotResponse(proto: ProtoDeleteBotResponse): DeleteBotResponse {
  if (!proto.deleted) throw new BotConversationError("invalid_response");
  return {
    deleted: true,
    botId: proto.botId,
  };
}

export function decodeGetBotDocumentResponse(
  proto: ProtoGetBotDocumentResponse,
): GetBotDocumentResponse {
  if (!proto.document) {
    throw new BotConversationError("invalid_response");
  }
  return {
    document: decodeBotDocument(proto.document),
  };
}

export function decodeSaveBotDocumentResponse(
  proto: ProtoSaveBotDocumentResponse | ProtoUndoBotMemoryChangeResponse,
): SaveBotDocumentResponse {
  if (!proto.document || !proto.bot) {
    throw new BotConversationError("invalid_response");
  }
  return {
    document: decodeBotDocument(proto.document),
    bot: decodeBotSummary(proto.bot),
  };
}

export function decodeSendBotMessageResponse(
  proto: ProtoSendBotMessageResponse,
): SendBotMessageResponse {
  if (!proto.bot || !proto.userItem) {
    throw new BotConversationError("invalid_response");
  }
  return sendBotMessageResponseSchema.parse({
    conversationId: proto.conversationId,
    bot: decodeBotSummary(proto.bot),
    turnId: proto.turnId,
    userItem: decodeBotConversationItem(proto.userItem),
    steered: proto.steered,
  });
}

export function decodeStopBotTurnResponse(proto: ProtoStopBotTurnResponse): StopBotTurnResponse {
  if (proto.status === "failed") {
    return stopBotTurnResponseSchema.parse({
      status: "failed",
      reason: proto.reason || "unavailable",
    });
  }
  return stopBotTurnResponseSchema.parse({ status: proto.status });
}

export function decodeMarkBotReadResponse(proto: ProtoMarkBotReadResponse): MarkBotReadResponse {
  if (!proto.bot) {
    throw new BotConversationError("invalid_response");
  }
  return {
    bot: decodeBotSummary(proto.bot),
  };
}

export function decodeAnswerDecisionCardResponse(
  proto: ProtoAnswerDecisionCardResponse,
): AnswerDecisionCardResponse {
  const rawCard = parseJsonOrUndefined(proto.cardJson);
  if (proto.ok) {
    if (!proto.bot || rawCard === undefined) {
      throw new BotConversationError("invalid_response");
    }
    return {
      ok: true,
      card: botDecisionCardViewSchema.parse(rawCard),
      bot: decodeBotSummary(proto.bot),
    };
  }
  return answerDecisionCardResponseSchema.parse({
    ok: false,
    reason: proto.reason || "not_found",
    ...(proto.detail.length > 0 && { detail: proto.detail }),
    ...(rawCard !== undefined && { card: botDecisionCardViewSchema.parse(rawCard) }),
  });
}

export function decodeReplyDecisionCardResponse(
  proto: ProtoReplyDecisionCardResponse,
): ReplyDecisionCardResponse {
  if (!proto.bot || !proto.userItem) {
    throw new BotConversationError("invalid_response");
  }
  return {
    bot: decodeBotSummary(proto.bot),
    userItem: decodeBotConversationItem(proto.userItem),
  };
}

/** Decode one `StreamBots` frame; a snapshot must carry the conversation version this client reads. */
export function decodeStreamBotsEvent({ eventJson }: StreamBotsResponse): BotStreamEvent {
  const event: unknown = JSON.parse(eventJson);
  if (typeof event === "object" && event !== null && "kind" in event && event.kind === "snapshot")
    requireBotConversationVersion(event, "protocolVersion");
  return botStreamEventSchema.parse(event);
}

/** The fields that a reason has no use for are empty. The schema keeps those of its kind. */
export function decodeBotMessageWait(proto: ProtoBotMessageWait): BotMessageWait {
  return botMessageWaitSchema.parse({
    turnId: proto.turnId,
    reason: {
      kind: proto.reason,
      codingPlan: proto.codingPlan || undefined,
      providerName: proto.providerName,
      resetsAt: proto.resetsAt,
    },
    asks: proto.asks,
    since: proto.since,
    messages: proto.messages.map(({ itemId, canEdit, canCancel }) => ({
      id: itemId,
      canEdit,
      canCancel,
    })),
  });
}
