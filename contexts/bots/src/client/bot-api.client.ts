import { BOT_API_PATHS, BOT_CONVERSATION_PROTOCOL_VERSION } from "../contract.ts";
import {
  createBotResponseSchema,
  getBotResponseSchema,
  listBotsResponseSchema,
  markBotReadResponseSchema,
  sendBotMessageResponseSchema,
  stopBotTurnResponseSchema,
  updateBotResponseSchema,
  type CreateBotRequest,
  type CreateBotResponse,
  type GetBotResponse,
  type ListBotsResponse,
  type MarkBotReadResponse,
  type SendBotMessageRequest,
  type SendBotMessageResponse,
  type StopBotTurnRequest,
  type StopBotTurnResponse,
  type UpdateBotRequest,
  type UpdateBotResponse,
} from "../contract.ts";
import type { BotApiTransport } from "./bot-api-transport.ts";
import {
  BotConversationError,
  parseBotConversationData,
  requireBotConversationVersion,
} from "./bot-conversation-protocol.ts";

export async function listBots(
  transport: BotApiTransport,
  signal?: AbortSignal,
): Promise<ListBotsResponse> {
  const raw = await transport.postJson(BOT_API_PATHS.list, {}, signal);
  return listBotsResponseSchema.parse(raw);
}

export async function createBot(
  transport: BotApiTransport,
  request: CreateBotRequest,
  signal?: AbortSignal,
): Promise<CreateBotResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.create,
    {
      name: request.name,
      preset: request.preset,
      avatar: request.avatar,
      ...(request.responsibility !== undefined && { responsibility: request.responsibility }),
      ...(request.runtime !== undefined && { runtime: request.runtime }),
      ...(request.agentDriver !== undefined && { agentDriver: request.agentDriver }),
      ...(request.imports !== undefined && { imports: request.imports }),
    },
    signal,
  );
  return createBotResponseSchema.parse(raw);
}

export async function getBot(
  transport: BotApiTransport,
  botId: string,
  signal?: AbortSignal,
): Promise<GetBotResponse> {
  let raw: unknown;
  try {
    raw = await transport.postJson(
      BOT_API_PATHS.get,
      { botId, protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION },
      signal,
    );
  } catch (error) {
    if (error instanceof SyntaxError) throw new BotConversationError("invalid_response", error);
    throw error;
  }
  requireBotConversationVersion(raw, "protocolVersion");
  return parseBotConversationData(getBotResponseSchema, raw);
}

export async function sendBotMessage(
  transport: BotApiTransport,
  request: SendBotMessageRequest,
  signal?: AbortSignal,
): Promise<SendBotMessageResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.message,
    {
      botId: request.botId,
      text: request.text,
      operationId: request.operationId,
      ...(request.untrustedSource !== undefined && { untrustedSource: request.untrustedSource }),
    },
    signal,
  );
  return sendBotMessageResponseSchema.parse(raw);
}

export async function stopBotTurn(
  transport: BotApiTransport,
  { botId, turnId }: StopBotTurnRequest,
  signal?: AbortSignal,
): Promise<StopBotTurnResponse> {
  const response = await transport.postJson(BOT_API_PATHS.stop, { botId, turnId }, signal);
  return stopBotTurnResponseSchema.parse(response);
}

export async function markBotRead(
  transport: BotApiTransport,
  botId: string,
  readSeq: number,
  signal?: AbortSignal,
): Promise<MarkBotReadResponse> {
  const raw = await transport.postJson(BOT_API_PATHS.markRead, { botId, readSeq }, signal);
  return markBotReadResponseSchema.parse(raw);
}

export async function updateBot(
  transport: BotApiTransport,
  request: UpdateBotRequest,
  signal?: AbortSignal,
): Promise<UpdateBotResponse> {
  const raw = await transport.postJson(
    BOT_API_PATHS.update,
    {
      botId: request.botId,
      action: request.action,
      ...(request.name !== undefined && { name: request.name }),
    },
    signal,
  );
  return updateBotResponseSchema.parse(raw);
}
