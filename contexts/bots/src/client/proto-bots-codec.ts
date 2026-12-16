import type {
  BotConversationItem as ProtoBotConversationItem,
  BotDocument as ProtoBotDocument,
  BotSummary as ProtoBotSummary,
  AnswerDecisionCardResponse as ProtoAnswerDecisionCardResponse,
  CreateBotResponse as ProtoCreateBotResponse,
  DeleteBotResponse as ProtoDeleteBotResponse,
  GetBotDocumentResponse as ProtoGetBotDocumentResponse,
  GetBotResponse as ProtoGetBotResponse,
  ListBotsResponse as ProtoListBotsResponse,
  MarkBotReadResponse as ProtoMarkBotReadResponse,
  ReplyDecisionCardResponse as ProtoReplyDecisionCardResponse,
  SaveBotDocumentResponse as ProtoSaveBotDocumentResponse,
  SendBotMessageResponse as ProtoSendBotMessageResponse,
  StopBotTurnResponse as ProtoStopBotTurnResponse,
  StreamBotsResponse,
  UpdateBotResponse as ProtoUpdateBotResponse,
} from "@sigo/daemon-protocol";

import {
  activeBotTurnSchema,
  answerDecisionCardResponseSchema,
  BOT_CONVERSATION_PROTOCOL_VERSION,
  botConversationItemSchema,
  botDecisionCardViewSchema,
  botDelegatedAnswerSchema,
  botDeliveryProofSchema,
  botDocumentSchema,
  botModelReadinessSchema,
  botStreamEventSchema,
  botSummarySchema,
  botTaskSchema,
  createBotResponseSchema,
  deleteBotResponseSchema,
  getBotDocumentResponseSchema,
  getBotResponseSchema,
  listBotsResponseSchema,
  markBotReadResponseSchema,
  replyDecisionCardResponseSchema,
  saveBotDocumentResponseSchema,
  sendBotMessageResponseSchema,
  stopBotTurnResponseSchema,
  updateBotResponseSchema,
  type AnswerDecisionCardResponse,
  type BotConversationItem,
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
} from "../contract.ts";
import { BotConversationError } from "./bot-conversation-protocol.ts";

export {
  mapBotRpcError,
  mapProtoBotErrorToHttpReply,
  ProtoBotRpcError,
  type ProtoBotHttpReply,
} from "./proto-bots-errors.ts";

function parseJsonOrUndefined(raw: string): unknown {
  if (!raw || raw.trim().length === 0) return undefined;
  return JSON.parse(raw) as unknown;
}

export function decodeProtoBotSummary(proto: ProtoBotSummary): BotSummary {
  return botSummarySchema.parse({
    id: proto.id,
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
      ...(rule.hasMaxDurationMs && { maxDurationMs: rule.maxDurationMs }),
      ...(rule.pattern.length > 0 && { pattern: rule.pattern }),
    })),
  });
}

export function decodeProtoBotDocument(proto: ProtoBotDocument): BotDocument {
  return botDocumentSchema.parse({
    kind: proto.kind,
    fileName: proto.fileName,
    content: proto.content,
    updatedAt: proto.updatedAt,
    updatedBy: proto.updatedBy,
  });
}

export function decodeProtoBotConversationItem(
  proto: ProtoBotConversationItem,
): BotConversationItem {
  if (proto.payloadJson.trim().length > 0) {
    const parsed: unknown = JSON.parse(proto.payloadJson);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return botConversationItemSchema.parse({
        ...parsed,
        id: proto.id,
        botId: proto.botId,
        seq: proto.seq,
        createdAt: proto.createdAt,
        kind: proto.kind,
      });
    }
  }
  if (proto.kind === "system_notice") {
    return {
      kind: "system_notice",
      id: proto.id,
      botId: proto.botId,
      seq: proto.seq,
      code:
        proto.code === "paused" ||
        proto.code === "resumed" ||
        proto.code === "migrated" ||
        proto.code === "stopped"
          ? proto.code
          : "created",
      text: proto.text,
      createdAt: proto.createdAt,
    };
  }
  if (proto.kind === "user_message") {
    return {
      kind: "user_message",
      id: proto.id,
      botId: proto.botId,
      seq: proto.seq,
      turnId: proto.turnId,
      text: proto.text,
      createdAt: proto.createdAt,
    };
  }
  return {
    kind: "assistant_message",
    id: proto.id,
    botId: proto.botId,
    seq: proto.seq,
    turnId: proto.turnId,
    parts: proto.parts.map((part) => ({
      kind: "text" as const,
      id: part.id,
      text: part.text,
    })),
    createdAt: proto.createdAt,
  };
}

export function decodeProtoListBotsResponse(proto: ProtoListBotsResponse): ListBotsResponse {
  return listBotsResponseSchema.parse({
    environmentId: proto.environmentId,
    revision: proto.revision,
    bots: proto.bots.map(decodeProtoBotSummary),
  });
}

export function decodeProtoCreateBotResponse(proto: ProtoCreateBotResponse): CreateBotResponse {
  if (!proto.bot) {
    throw new BotConversationError("invalid_response");
  }
  const rawReadiness = parseJsonOrUndefined(proto.modelReadinessJson);
  return createBotResponseSchema.parse({
    bot: decodeProtoBotSummary(proto.bot),
    items: proto.items.map(decodeProtoBotConversationItem),
    documents: proto.documents.map(decodeProtoBotDocument),
    ...(rawReadiness !== undefined && {
      modelReadiness: botModelReadinessSchema.parse(rawReadiness),
    }),
  });
}

export function decodeProtoGetBotResponse(
  proto: ProtoGetBotResponse,
): GetBotResponse & { readonly protocolVersion: number } {
  if (!proto.bot) {
    throw new BotConversationError("invalid_response");
  }
  const decisionCards = proto.decisionCardsJson
    .filter((raw) => raw.trim().length > 0)
    .map((raw) => botDecisionCardViewSchema.parse(JSON.parse(raw) as unknown));
  const tasks = proto.tasksJson
    .filter((raw) => raw.trim().length > 0)
    .map((raw) => botTaskSchema.parse(JSON.parse(raw) as unknown));
  const delegatedAnswers = proto.delegatedAnswersJson
    .filter((raw) => raw.trim().length > 0)
    .map((raw) => botDelegatedAnswerSchema.parse(JSON.parse(raw) as unknown));
  const proofs = proto.proofsJson
    .filter((raw) => raw.trim().length > 0)
    .map((raw) => botDeliveryProofSchema.parse(JSON.parse(raw) as unknown));
  const rawActiveTurn = parseJsonOrUndefined(proto.activeTurnJson);
  const rawReadiness = parseJsonOrUndefined(proto.modelReadinessJson);
  const parsed = getBotResponseSchema.parse({
    bot: decodeProtoBotSummary(proto.bot),
    items: proto.items.map(decodeProtoBotConversationItem),
    documents: proto.documents.map(decodeProtoBotDocument),
    tasks,
    decisionCards,
    delegatedAnswers,
    proofs,
    activeTurn:
      rawActiveTurn !== undefined && rawActiveTurn !== null
        ? activeBotTurnSchema.parse(rawActiveTurn)
        : null,
    ...(rawReadiness !== undefined && {
      modelReadiness: botModelReadinessSchema.parse(rawReadiness),
    }),
  });
  return { ...parsed, protocolVersion: proto.protocolVersion };
}

export function decodeProtoUpdateBotResponse(proto: ProtoUpdateBotResponse): UpdateBotResponse {
  if (!proto.bot) {
    throw new BotConversationError("invalid_response");
  }
  return updateBotResponseSchema.parse({
    bot: decodeProtoBotSummary(proto.bot),
  });
}

export function decodeProtoDeleteBotResponse(proto: ProtoDeleteBotResponse): DeleteBotResponse {
  return deleteBotResponseSchema.parse({
    deleted: proto.deleted,
    botId: proto.botId,
  });
}

export function decodeProtoGetBotDocumentResponse(
  proto: ProtoGetBotDocumentResponse,
): GetBotDocumentResponse {
  if (!proto.document) {
    throw new BotConversationError("invalid_response");
  }
  return getBotDocumentResponseSchema.parse({
    document: decodeProtoBotDocument(proto.document),
  });
}

export function decodeProtoSaveBotDocumentResponse(
  proto: ProtoSaveBotDocumentResponse,
): SaveBotDocumentResponse {
  if (!proto.document || !proto.bot) {
    throw new BotConversationError("invalid_response");
  }
  return saveBotDocumentResponseSchema.parse({
    document: decodeProtoBotDocument(proto.document),
    bot: decodeProtoBotSummary(proto.bot),
  });
}

export function decodeProtoSendBotMessageResponse(
  proto: ProtoSendBotMessageResponse,
): SendBotMessageResponse {
  if (!proto.bot || !proto.userItem) {
    throw new BotConversationError("invalid_response");
  }
  return sendBotMessageResponseSchema.parse({
    bot: decodeProtoBotSummary(proto.bot),
    turnId: proto.turnId,
    userItem: decodeProtoBotConversationItem(proto.userItem),
    steered: proto.steered,
  });
}

export function decodeProtoStopBotTurnResponse(
  proto: ProtoStopBotTurnResponse,
): StopBotTurnResponse {
  if (proto.status === "failed") {
    return stopBotTurnResponseSchema.parse({
      status: "failed",
      reason: proto.reason || "unavailable",
    });
  }
  return stopBotTurnResponseSchema.parse({ status: proto.status });
}

export function decodeProtoMarkBotReadResponse(
  proto: ProtoMarkBotReadResponse,
): MarkBotReadResponse {
  if (!proto.bot) {
    throw new BotConversationError("invalid_response");
  }
  return markBotReadResponseSchema.parse({
    bot: decodeProtoBotSummary(proto.bot),
  });
}

export function decodeProtoAnswerDecisionCardResponse(
  proto: ProtoAnswerDecisionCardResponse,
): AnswerDecisionCardResponse {
  const rawCard = parseJsonOrUndefined(proto.cardJson);
  const rawTask = parseJsonOrUndefined(proto.taskJson);
  if (proto.ok) {
    if (!proto.bot || rawCard === undefined) {
      throw new BotConversationError("invalid_response");
    }
    return answerDecisionCardResponseSchema.parse({
      ok: true,
      card: botDecisionCardViewSchema.parse(rawCard),
      bot: decodeProtoBotSummary(proto.bot),
      ...(rawTask !== undefined && { task: botTaskSchema.parse(rawTask) }),
    });
  }
  return answerDecisionCardResponseSchema.parse({
    ok: false,
    reason: proto.reason || "not_found",
    ...(proto.detail.length > 0 && { detail: proto.detail }),
    ...(rawCard !== undefined && { card: botDecisionCardViewSchema.parse(rawCard) }),
  });
}

export function decodeProtoReplyDecisionCardResponse(
  proto: ProtoReplyDecisionCardResponse,
): ReplyDecisionCardResponse {
  if (!proto.bot || !proto.userItem) {
    throw new BotConversationError("invalid_response");
  }
  return replyDecisionCardResponseSchema.parse({
    bot: decodeProtoBotSummary(proto.bot),
    userItem: decodeProtoBotConversationItem(proto.userItem),
    routedToTerminal: proto.routedToTerminal,
  });
}

export type DecodedProtoBotStreamEvent = BotStreamEvent & {
  readonly protocolVersion?: number | undefined;
};

export function decodeProtoStreamBotsEvent(frame: StreamBotsResponse): DecodedProtoBotStreamEvent {
  const parsed: unknown = JSON.parse(frame.eventJson);
  const event = botStreamEventSchema.parse(parsed);
  if (event.kind === "snapshot") {
    const rawVersion =
      typeof parsed === "object" && parsed !== null && "protocolVersion" in parsed
        ? parsed.protocolVersion
        : undefined;
    return {
      ...event,
      protocolVersion:
        typeof rawVersion === "number" ? rawVersion : BOT_CONVERSATION_PROTOCOL_VERSION,
    };
  }
  return event;
}
