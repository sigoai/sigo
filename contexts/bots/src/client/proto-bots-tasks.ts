import {
  BotsService,
  type DaemonRpcClient,
  type CorrectDelegatedAnswerResponse as ProtoCorrectDelegatedAnswerResponse,
  type CreateBotTaskResponse as ProtoCreateBotTaskResponse,
  type GetBotInboxResponse,
  type ListBotTasksResponse as ProtoListBotTasksResponse,
  type UpdateBotPolicyResponse as ProtoUpdateBotPolicyResponse,
  type UpdateBotTaskResponse as ProtoUpdateBotTaskResponse,
} from "@sigo/daemon-protocol";

import {
  BOT_API_PATHS,
  botDecisionCardViewSchema,
  botDelegatedAnswerSchema,
  botInboxResponseSchema,
  botTaskInboxEntrySchema,
  botTaskSchema,
  correctDelegatedAnswerRequestSchema,
  correctDelegatedAnswerResponseSchema,
  createBotTaskRequestSchema,
  createBotTaskResponseSchema,
  listBotTasksRequestSchema,
  listBotTasksResponseSchema,
  updateBotPolicyRequestSchema,
  updateBotPolicyResponseSchema,
  updateBotTaskRequestSchema,
  updateBotTaskResponseSchema,
  type BotInboxResponse,
  type CorrectDelegatedAnswerResponse,
  type CreateBotTaskResponse,
  type ListBotTasksResponse,
  type UpdateBotPolicyResponse,
  type UpdateBotTaskResponse,
} from "../contract.ts";
import { BotConversationError } from "./bot-conversation-protocol.ts";
import { decodeProtoBotSummary } from "./proto-bots-codec.ts";

function parseJsonOrThrow(raw: string): unknown {
  if (!raw || raw.trim().length === 0) {
    throw new BotConversationError("invalid_response");
  }
  return JSON.parse(raw) as unknown;
}

export function decodeProtoListBotTasksResponse(
  proto: ProtoListBotTasksResponse,
): ListBotTasksResponse {
  return listBotTasksResponseSchema.parse({
    tasks: proto.tasksJson
      .filter((raw) => raw.trim().length > 0)
      .map((raw) => botTaskSchema.parse(JSON.parse(raw) as unknown)),
    decisionCards: proto.decisionCardsJson
      .filter((raw) => raw.trim().length > 0)
      .map((raw) => botDecisionCardViewSchema.parse(JSON.parse(raw) as unknown)),
    delegatedAnswers: proto.delegatedAnswersJson
      .filter((raw) => raw.trim().length > 0)
      .map((raw) => botDelegatedAnswerSchema.parse(JSON.parse(raw) as unknown)),
  });
}

export function decodeProtoCreateBotTaskResponse(
  proto: ProtoCreateBotTaskResponse,
): CreateBotTaskResponse {
  if (!proto.bot) {
    throw new BotConversationError("invalid_response");
  }
  return createBotTaskResponseSchema.parse({
    bot: decodeProtoBotSummary(proto.bot),
    task: botTaskSchema.parse(parseJsonOrThrow(proto.taskJson)),
  });
}

export function decodeProtoUpdateBotTaskResponse(
  proto: ProtoUpdateBotTaskResponse,
): UpdateBotTaskResponse {
  if (!proto.bot) {
    throw new BotConversationError("invalid_response");
  }
  return updateBotTaskResponseSchema.parse({
    bot: decodeProtoBotSummary(proto.bot),
    task: botTaskSchema.parse(parseJsonOrThrow(proto.taskJson)),
  });
}

export function decodeProtoCorrectDelegatedAnswerResponse(
  proto: ProtoCorrectDelegatedAnswerResponse,
): CorrectDelegatedAnswerResponse {
  if (!proto.bot) {
    throw new BotConversationError("invalid_response");
  }
  return correctDelegatedAnswerResponseSchema.parse({
    bot: decodeProtoBotSummary(proto.bot),
    delegatedAnswer: botDelegatedAnswerSchema.parse(parseJsonOrThrow(proto.delegatedAnswerJson)),
    routedToTerminal: proto.routedToTerminal,
  });
}

export function decodeProtoUpdateBotPolicyResponse(
  proto: ProtoUpdateBotPolicyResponse,
): UpdateBotPolicyResponse {
  if (!proto.bot) {
    throw new BotConversationError("invalid_response");
  }
  return updateBotPolicyResponseSchema.parse({
    bot: decodeProtoBotSummary(proto.bot),
  });
}

export function decodeProtoGetBotInboxResponse(proto: GetBotInboxResponse): BotInboxResponse {
  return botInboxResponseSchema.parse({
    environmentId: proto.environmentId,
    revision: proto.revision,
    entries: proto.entriesJson
      .filter((raw) => raw.trim().length > 0)
      .map((raw) => botTaskInboxEntrySchema.parse(JSON.parse(raw) as unknown)),
  });
}

/** Dispatch Bot Tasks, delegation, policy, and Bot Inbox unary RPCs over `BotsService`. */
export async function callProtoBotTaskRoute(
  rpc: DaemonRpcClient,
  path: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ readonly matched: true; readonly result: unknown } | { readonly matched: false }> {
  const callOptions = signal ? { signal } : undefined;
  if (path === BOT_API_PATHS.listTasks) {
    const req = listBotTasksRequestSchema.parse(body);
    const resp = await rpc.unary(
      BotsService.method.listBotTasks,
      { botId: req.botId },
      callOptions,
    );
    return { matched: true, result: decodeProtoListBotTasksResponse(resp) };
  }
  if (path === BOT_API_PATHS.createTask) {
    const req = createBotTaskRequestSchema.parse(body);
    const resp = await rpc.unary(
      BotsService.method.createBotTask,
      {
        botId: req.botId,
        title: req.title,
        source: req.source ?? "",
        acceptanceCriteria: [...(req.acceptanceCriteria ?? [])],
        hasStartSession: req.startSession !== undefined,
        startSession: req.startSession ?? true,
        command: req.command ?? "",
        cwd: req.cwd ?? "",
      },
      callOptions,
    );
    return { matched: true, result: decodeProtoCreateBotTaskResponse(resp) };
  }
  if (path === BOT_API_PATHS.updateTask) {
    const req = updateBotTaskRequestSchema.parse(body);
    const resp = await rpc.unary(
      BotsService.method.updateBotTask,
      {
        botId: req.botId,
        taskId: req.taskId,
        action: req.action,
        status: req.status ?? "",
        hasCriteria: req.criteria !== undefined,
        criteriaJson: (req.criteria ?? []).map((item) => JSON.stringify(item)),
      },
      callOptions,
    );
    return { matched: true, result: decodeProtoUpdateBotTaskResponse(resp) };
  }
  if (path === BOT_API_PATHS.correctDelegated) {
    const req = correctDelegatedAnswerRequestSchema.parse(body);
    const resp = await rpc.unary(
      BotsService.method.correctDelegatedAnswer,
      {
        botId: req.botId,
        delegatedAnswerId: req.delegatedAnswerId,
        correction: req.correction,
      },
      callOptions,
    );
    return { matched: true, result: decodeProtoCorrectDelegatedAnswerResponse(resp) };
  }
  if (path === BOT_API_PATHS.updatePolicy) {
    const req = updateBotPolicyRequestSchema.parse(body);
    const resp = await rpc.unary(
      BotsService.method.updateBotPolicy,
      {
        botId: req.botId,
        autonomyLevel: req.autonomyLevel ?? "",
        hasGuardrails: req.guardrails !== undefined,
        guardrails: (req.guardrails ?? []).map((rule) => ({
          id: rule.id,
          label: rule.label,
          description: rule.description,
          enabled: rule.enabled,
          nonDelegable: rule.nonDelegable,
          hasMaxDurationMs: rule.maxDurationMs !== undefined,
          maxDurationMs: rule.maxDurationMs ?? 0,
          pattern: rule.pattern ?? "",
        })),
      },
      callOptions,
    );
    return { matched: true, result: decodeProtoUpdateBotPolicyResponse(resp) };
  }
  if (path === BOT_API_PATHS.inbox) {
    const resp = await rpc.unary(BotsService.method.getBotInbox, {}, callOptions);
    return { matched: true, result: decodeProtoGetBotInboxResponse(resp) };
  }
  return { matched: false };
}
