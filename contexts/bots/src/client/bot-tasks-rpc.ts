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
  botDecisionCardViewSchema,
  botDelegatedAnswerSchema,
  botTaskInboxEntrySchema,
  botTaskSchema,
  type BotInboxResponse,
  type CorrectDelegatedAnswerResponse,
  type CreateBotTaskResponse,
  type ListBotTasksResponse,
  type UpdateBotPolicyResponse,
  type UpdateBotTaskResponse,
  type CorrectDelegatedAnswerRequest,
  type CreateBotTaskRequest,
  type UpdateBotPolicyRequest,
  type UpdateBotTaskRequest,
} from "../contract.ts";
import { BotConversationError } from "./bot-conversation-protocol.ts";
import { decodeBotSummary } from "./bots-codec.ts";

function parseJsonOrThrow(raw: string): unknown {
  if (!raw || raw.trim().length === 0) {
    throw new BotConversationError("invalid_response");
  }
  return JSON.parse(raw) as unknown;
}

export function decodeListBotTasksResponse(proto: ProtoListBotTasksResponse): ListBotTasksResponse {
  return {
    tasks: proto.tasksJson
      .filter((raw) => raw.trim().length > 0)
      .map((raw) => botTaskSchema.parse(JSON.parse(raw) as unknown)),
    decisionCards: proto.decisionCardsJson
      .filter((raw) => raw.trim().length > 0)
      .map((raw) => botDecisionCardViewSchema.parse(JSON.parse(raw) as unknown)),
    delegatedAnswers: proto.delegatedAnswersJson
      .filter((raw) => raw.trim().length > 0)
      .map((raw) => botDelegatedAnswerSchema.parse(JSON.parse(raw) as unknown)),
  };
}

export function decodeCreateBotTaskResponse(
  proto: ProtoCreateBotTaskResponse,
): CreateBotTaskResponse {
  if (!proto.bot) {
    throw new BotConversationError("invalid_response");
  }
  return {
    bot: decodeBotSummary(proto.bot),
    task: botTaskSchema.parse(parseJsonOrThrow(proto.taskJson)),
  };
}

export function decodeUpdateBotTaskResponse(
  proto: ProtoUpdateBotTaskResponse,
): UpdateBotTaskResponse {
  if (!proto.bot) {
    throw new BotConversationError("invalid_response");
  }
  return {
    bot: decodeBotSummary(proto.bot),
    task: botTaskSchema.parse(parseJsonOrThrow(proto.taskJson)),
  };
}

export function decodeCorrectDelegatedAnswerResponse(
  proto: ProtoCorrectDelegatedAnswerResponse,
): CorrectDelegatedAnswerResponse {
  if (!proto.bot) {
    throw new BotConversationError("invalid_response");
  }
  return {
    bot: decodeBotSummary(proto.bot),
    delegatedAnswer: botDelegatedAnswerSchema.parse(parseJsonOrThrow(proto.delegatedAnswerJson)),
    routedToTerminal: proto.routedToTerminal,
  };
}

export function decodeUpdateBotPolicyResponse(
  proto: ProtoUpdateBotPolicyResponse,
): UpdateBotPolicyResponse {
  if (!proto.bot) {
    throw new BotConversationError("invalid_response");
  }
  return {
    bot: decodeBotSummary(proto.bot),
  };
}

export function decodeGetBotInboxResponse(proto: GetBotInboxResponse): BotInboxResponse {
  return {
    environmentId: proto.environmentId,
    revision: proto.revision,
    entries: proto.entriesJson
      .filter((raw) => raw.trim().length > 0)
      .map((raw) => botTaskInboxEntrySchema.parse(JSON.parse(raw) as unknown)),
  };
}

export async function listBotTasks(
  rpc: DaemonRpcClient,
  botId: string,
  signal?: AbortSignal,
): Promise<ListBotTasksResponse> {
  const reply = await rpc.unary(BotsService.method.listBotTasks, { botId }, signal && { signal });
  return decodeListBotTasksResponse(reply);
}

export async function createBotTask(
  rpc: DaemonRpcClient,
  request: CreateBotTaskRequest,
  signal?: AbortSignal,
): Promise<CreateBotTaskResponse> {
  const reply = await rpc.unary(
    BotsService.method.createBotTask,
    {
      botId: request.botId,
      title: request.title,
      source: request.source ?? "",
      acceptanceCriteria: [...(request.acceptanceCriteria ?? [])],
      hasStartSession: request.startSession !== undefined,
      startSession: request.startSession ?? true,
      command: request.command ?? "",
      cwd: request.cwd ?? "",
    },
    signal && { signal },
  );
  return decodeCreateBotTaskResponse(reply);
}

export async function updateBotTask(
  rpc: DaemonRpcClient,
  request: UpdateBotTaskRequest,
  signal?: AbortSignal,
): Promise<UpdateBotTaskResponse> {
  const reply = await rpc.unary(
    BotsService.method.updateBotTask,
    {
      botId: request.botId,
      taskId: request.taskId,
      action: request.action,
      status: request.status ?? "",
      hasCriteria: request.criteria !== undefined,
      criteriaJson: (request.criteria ?? []).map((item) => JSON.stringify(item)),
    },
    signal && { signal },
  );
  return decodeUpdateBotTaskResponse(reply);
}

export async function correctDelegatedAnswer(
  rpc: DaemonRpcClient,
  request: CorrectDelegatedAnswerRequest,
  signal?: AbortSignal,
): Promise<CorrectDelegatedAnswerResponse> {
  const reply = await rpc.unary(
    BotsService.method.correctDelegatedAnswer,
    {
      botId: request.botId,
      delegatedAnswerId: request.delegatedAnswerId,
      correction: request.correction,
    },
    signal && { signal },
  );
  return decodeCorrectDelegatedAnswerResponse(reply);
}

export async function updateBotPolicy(
  rpc: DaemonRpcClient,
  request: UpdateBotPolicyRequest,
  signal?: AbortSignal,
): Promise<UpdateBotPolicyResponse> {
  const reply = await rpc.unary(
    BotsService.method.updateBotPolicy,
    {
      botId: request.botId,
      autonomyLevel: request.autonomyLevel ?? "",
      hasGuardrails: request.guardrails !== undefined,
      guardrails: (request.guardrails ?? []).map((rule) => ({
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
    signal && { signal },
  );
  return decodeUpdateBotPolicyResponse(reply);
}

export async function listBotInbox(
  rpc: DaemonRpcClient,
  signal?: AbortSignal,
): Promise<BotInboxResponse> {
  const reply = await rpc.unary(BotsService.method.getBotInbox, {}, signal && { signal });
  return decodeGetBotInboxResponse(reply);
}
