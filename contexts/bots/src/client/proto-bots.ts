import {
  BOT_CONVERSATION_VERSION_MISMATCH_DOMAIN_CODE,
  BOT_NOT_FOUND_DOMAIN_CODE,
  BotsService,
  createDaemonRpcClient,
  isDaemonRpcError,
  StatusCode,
  type BotConversationItem as ProtoBotConversationItem,
  type BotDocument as ProtoBotDocument,
  type BotSummary as ProtoBotSummary,
  type DaemonRpcClient,
  type ProtoCreateBotResponse,
  type ProtoDeleteBotResponse,
  type ProtoGetBotDocumentResponse,
  type ProtoGetBotResponse,
  type ProtoListBotsResponse,
  type ProtoSaveBotDocumentResponse,
  type ProtoUpdateBotResponse,
} from "@sigo/daemon-protocol";
import { openLocalSession, type Carrier } from "@sigo/secure-channel";

import {
  BOT_API_PATHS,
  BOT_CONVERSATION_PROTOCOL_VERSION,
  botDocumentSchema,
  botSummarySchema,
  createBotRequestSchema,
  createBotResponseSchema,
  deleteBotRequestSchema,
  deleteBotResponseSchema,
  getBotDocumentRequestSchema,
  getBotDocumentResponseSchema,
  getBotRequestSchema,
  getBotResponseSchema,
  listBotsResponseSchema,
  saveBotDocumentRequestSchema,
  saveBotDocumentResponseSchema,
  updateBotRequestSchema,
  updateBotResponseSchema,
  type BotConversationItem,
  type BotDocument,
  type BotSummary,
  type CreateBotResponse,
  type DeleteBotResponse,
  type GetBotDocumentResponse,
  type GetBotResponse,
  type ListBotsResponse,
  type SaveBotDocumentResponse,
  type UpdateBotResponse,
} from "../contract.ts";
import type { BotApiTransport } from "./bot-api-transport.ts";
import { BotConversationError } from "./bot-conversation-protocol.ts";

/** Bots CRUD and Materials paths served by `sigo.bots.v1.BotsService` in `sigo-runtime`. */
export const PROTO_BOT_PATHS: ReadonlySet<string> = new Set([
  BOT_API_PATHS.list,
  BOT_API_PATHS.create,
  BOT_API_PATHS.get,
  BOT_API_PATHS.update,
  BOT_API_PATHS.delete,
  BOT_API_PATHS.getDocument,
  BOT_API_PATHS.saveDocument,
]);

/** Typed RPC error surfaced when a `BotsService` proto call returns a non-OK trailer. */
export class ProtoBotRpcError extends Error {
  override name = "ProtoBotRpcError";
  readonly status: StatusCode;
  readonly domainCode: string;
  readonly rpcMessage: string;

  constructor(status: StatusCode, domainCode: string, message: string) {
    super(domainCode ? `${domainCode}: ${message}` : message);
    this.status = status;
    this.domainCode = domainCode;
    this.rpcMessage = message;
  }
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

function decodeProtoBotConversationItem(proto: ProtoBotConversationItem): BotConversationItem {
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
  return createBotResponseSchema.parse({
    bot: decodeProtoBotSummary(proto.bot),
    items: proto.items.map(decodeProtoBotConversationItem),
    documents: proto.documents.map(decodeProtoBotDocument),
  });
}

export function decodeProtoGetBotResponse(
  proto: ProtoGetBotResponse,
): GetBotResponse & { readonly protocolVersion: number } {
  if (!proto.bot) {
    throw new BotConversationError("invalid_response");
  }
  const parsed = getBotResponseSchema.parse({
    bot: decodeProtoBotSummary(proto.bot),
    items: proto.items.map(decodeProtoBotConversationItem),
    documents: proto.documents.map(decodeProtoBotDocument),
    tasks: [],
    decisionCards: [],
    delegatedAnswers: [],
    proofs: [],
    activeTurn: null,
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

function mapBotRpcError(path: string, error: unknown): never {
  if (isDaemonRpcError(error)) {
    if (path === BOT_API_PATHS.get) {
      if (error.domainCode === BOT_NOT_FOUND_DOMAIN_CODE || error.status === StatusCode.NOT_FOUND) {
        throw new BotConversationError("not_found", error);
      }
      if (
        error.domainCode === BOT_CONVERSATION_VERSION_MISMATCH_DOMAIN_CODE ||
        error.status === StatusCode.FAILED_PRECONDITION
      ) {
        throw new BotConversationError("unsupported_version", error);
      }
    }
    throw new ProtoBotRpcError(error.status, error.domainCode, error.rpcMessage);
  }
  throw error;
}

/** Invoke a `BotsService` Protobuf RPC corresponding to a `/api/bots/*` contract route. */
export async function callProtoBotRoute(
  rpc: DaemonRpcClient,
  path: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  const callOptions = signal ? { signal } : undefined;
  try {
    if (path === BOT_API_PATHS.list) {
      const resp = await rpc.unary(BotsService.method.listBots, {}, callOptions);
      return decodeProtoListBotsResponse(resp);
    }
    if (path === BOT_API_PATHS.create) {
      const req = createBotRequestSchema.parse(body);
      const resp = await rpc.unary(
        BotsService.method.createBot,
        {
          name: req.name,
          preset: req.preset,
          avatar: { seed: req.avatar.seed, tone: req.avatar.tone },
          responsibility: req.responsibility ?? "",
          runtime: req.runtime ?? "local",
          agentDriver: req.agentDriver ?? "claude-code",
          ...(req.imports && {
            imports: {
              soul: req.imports.soul ?? "",
              memory: req.imports.memory ?? "",
              agents: req.imports.agents ?? "",
            },
          }),
        },
        callOptions,
      );
      return decodeProtoCreateBotResponse(resp);
    }
    if (path === BOT_API_PATHS.get) {
      const req = getBotRequestSchema.parse(body);
      const resp = await rpc.unary(
        BotsService.method.getBot,
        {
          botId: req.botId,
          protocolVersion: req.protocolVersion ?? BOT_CONVERSATION_PROTOCOL_VERSION,
        },
        callOptions,
      );
      return decodeProtoGetBotResponse(resp);
    }
    if (path === BOT_API_PATHS.update) {
      const req = updateBotRequestSchema.parse(body);
      const resp = await rpc.unary(
        BotsService.method.updateBot,
        {
          botId: req.botId,
          action: req.action,
          name: req.name ?? "",
        },
        callOptions,
      );
      return decodeProtoUpdateBotResponse(resp);
    }
    if (path === BOT_API_PATHS.delete) {
      const req = deleteBotRequestSchema.parse(body);
      const resp = await rpc.unary(BotsService.method.deleteBot, { botId: req.botId }, callOptions);
      return decodeProtoDeleteBotResponse(resp);
    }
    if (path === BOT_API_PATHS.getDocument) {
      const req = getBotDocumentRequestSchema.parse(body);
      const resp = await rpc.unary(
        BotsService.method.getBotDocument,
        { botId: req.botId, kind: req.kind },
        callOptions,
      );
      return decodeProtoGetBotDocumentResponse(resp);
    }
    if (path === BOT_API_PATHS.saveDocument) {
      const req = saveBotDocumentRequestSchema.parse(body);
      const resp = await rpc.unary(
        BotsService.method.saveBotDocument,
        { botId: req.botId, kind: req.kind, content: req.content },
        callOptions,
      );
      return decodeProtoSaveBotDocumentResponse(resp);
    }
  } catch (error) {
    mapBotRpcError(path, error);
  }
  throw new Error(`Unsupported proto Bot route: ${path}`);
}

/**
 * Create a `BotApiTransport` routing Bots CRUD and Materials over `BotsService` Protobuf RPCs
 * while delegating not-yet-ported Bot routes to `fallback`.
 */
export function createProtoBotTransport(
  openCarrier: (signal?: AbortSignal) => Carrier | Promise<Carrier>,
  fallback: BotApiTransport,
): BotApiTransport {
  return {
    async postJson(path, body, signal) {
      if (!PROTO_BOT_PATHS.has(path)) {
        return fallback.postJson(path, body, signal);
      }
      const carrier = await openCarrier(signal);
      const session = await openLocalSession(carrier, "initiator");
      const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
      try {
        return await callProtoBotRoute(rpc, path, body, signal);
      } finally {
        rpc.dispose();
        session.close();
      }
    },
    openStream(path, body, signal) {
      return fallback.openStream(path, body, signal);
    },
  };
}
