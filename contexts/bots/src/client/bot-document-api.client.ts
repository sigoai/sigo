import { BOT_API_PATHS } from "../contract.ts";
import {
  answerDecisionCardResponseSchema,
  botInboxResponseSchema,
  correctDelegatedAnswerResponseSchema,
  createBotTaskResponseSchema,
  deleteBotResponseSchema,
  getBotDocumentResponseSchema,
  listBotTasksResponseSchema,
  replyDecisionCardResponseSchema,
  saveBotDocumentResponseSchema,
  updateBotPolicyResponseSchema,
  updateBotTaskResponseSchema,
  type AnswerDecisionCardRequest,
  type AnswerDecisionCardResponse,
  type BotDocumentKind,
  type BotInboxResponse,
  type CorrectDelegatedAnswerRequest,
  type CorrectDelegatedAnswerResponse,
  type CreateBotTaskRequest,
  type CreateBotTaskResponse,
  type DeleteBotResponse,
  type GetBotDocumentResponse,
  type ListBotTasksResponse,
  type ReplyDecisionCardRequest,
  type ReplyDecisionCardResponse,
  type SaveBotDocumentResponse,
  type UpdateBotPolicyRequest,
  type UpdateBotPolicyResponse,
  type UpdateBotTaskRequest,
  type UpdateBotTaskResponse,
} from "../contract.ts";
import type { BotApiTransport } from "./bot-api-transport.ts";

export async function getBotDocument(
  transport: BotApiTransport,
  botId: string,
  kind: BotDocumentKind,
  signal?: AbortSignal,
): Promise<GetBotDocumentResponse> {
  const raw = await transport.postJson(BOT_API_PATHS.getDocument, { botId, kind }, signal);
  return getBotDocumentResponseSchema.parse(raw);
}

export async function saveBotDocument(
  transport: BotApiTransport,
  botId: string,
  kind: BotDocumentKind,
  content: string,
  signal?: AbortSignal,
): Promise<SaveBotDocumentResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.saveDocument,
    { botId, kind, content },
    signal,
  );
  return saveBotDocumentResponseSchema.parse(raw);
}

export async function deleteBot(
  transport: BotApiTransport,
  botId: string,
  signal?: AbortSignal,
): Promise<DeleteBotResponse> {
  const raw = await transport.postJson(BOT_API_PATHS.delete, { botId }, signal);
  return deleteBotResponseSchema.parse(raw);
}

export async function listBotTasks(
  transport: BotApiTransport,
  botId: string,
  signal?: AbortSignal,
): Promise<ListBotTasksResponse> {
  const raw = await transport.postJson(BOT_API_PATHS.listTasks, { botId }, signal);
  return listBotTasksResponseSchema.parse(raw);
}

export async function createBotTask(
  transport: BotApiTransport,
  request: CreateBotTaskRequest,
  signal?: AbortSignal,
): Promise<CreateBotTaskResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.createTask,
    {
      botId: request.botId,
      title: request.title,
      ...(request.source !== undefined && { source: request.source }),
      ...(request.acceptanceCriteria !== undefined && {
        acceptanceCriteria: request.acceptanceCriteria,
      }),
      ...(request.startSession !== undefined && { startSession: request.startSession }),
      ...(request.command !== undefined && { command: request.command }),
      ...(request.cwd !== undefined && { cwd: request.cwd }),
    },
    signal,
  );
  return createBotTaskResponseSchema.parse(raw);
}

export async function updateBotTask(
  transport: BotApiTransport,
  request: UpdateBotTaskRequest,
  signal?: AbortSignal,
): Promise<UpdateBotTaskResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.updateTask,
    {
      botId: request.botId,
      taskId: request.taskId,
      action: request.action,
      ...(request.status !== undefined && { status: request.status }),
      ...(request.criteria !== undefined && { criteria: request.criteria }),
    },
    signal,
  );
  return updateBotTaskResponseSchema.parse(raw);
}

export async function answerDecisionCard(
  transport: BotApiTransport,
  request: AnswerDecisionCardRequest,
  signal?: AbortSignal,
): Promise<AnswerDecisionCardResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.answerDecision,
    {
      botId: request.botId,
      cardId: request.cardId,
      expectedVersion: request.expectedVersion,
      answer: request.answer,
      ...(request.deviceLabel !== undefined && { deviceLabel: request.deviceLabel }),
    },
    signal,
  );
  return answerDecisionCardResponseSchema.parse(raw);
}

export async function replyDecisionCard(
  transport: BotApiTransport,
  request: ReplyDecisionCardRequest,
  signal?: AbortSignal,
): Promise<ReplyDecisionCardResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.replyDecision,
    {
      botId: request.botId,
      cardId: request.cardId,
      text: request.text,
      operationId: request.operationId,
    },
    signal,
  );
  return replyDecisionCardResponseSchema.parse(raw);
}

export async function correctDelegatedAnswer(
  transport: BotApiTransport,
  request: CorrectDelegatedAnswerRequest,
  signal?: AbortSignal,
): Promise<CorrectDelegatedAnswerResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.correctDelegated,
    {
      botId: request.botId,
      delegatedAnswerId: request.delegatedAnswerId,
      correction: request.correction,
    },
    signal,
  );
  return correctDelegatedAnswerResponseSchema.parse(raw);
}

export async function updateBotPolicy(
  transport: BotApiTransport,
  request: UpdateBotPolicyRequest,
  signal?: AbortSignal,
): Promise<UpdateBotPolicyResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.updatePolicy,
    {
      botId: request.botId,
      ...(request.autonomyLevel !== undefined && { autonomyLevel: request.autonomyLevel }),
      ...(request.guardrails !== undefined && { guardrails: request.guardrails }),
    },
    signal,
  );
  return updateBotPolicyResponseSchema.parse(raw);
}

export async function listBotInbox(
  transport: BotApiTransport,
  signal?: AbortSignal,
): Promise<BotInboxResponse> {
  const raw = await transport.postJson(BOT_API_PATHS.inbox, {}, signal);
  return botInboxResponseSchema.parse(raw);
}
