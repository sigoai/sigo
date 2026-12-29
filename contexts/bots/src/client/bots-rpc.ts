import { BotsService, type DaemonRpcClient } from "@sigo/daemon-protocol";

import {
  BOT_CONVERSATION_PROTOCOL_VERSION,
  type AnswerDecisionCardRequest,
  type AnswerDecisionCardResponse,
  type BotDocumentKind,
  type CreateBotRequest,
  type CreateBotResponse,
  type DeleteBotResponse,
  type GetBotDocumentResponse,
  type GetBotResponse,
  botConversationTranscriptSchema,
  type BotConversationTranscript,
  botConversationListSchema,
  type BotConversationSummary,
  type ListBotsResponse,
  type MarkBotReadResponse,
  type ReplyDecisionCardRequest,
  type ReplyDecisionCardResponse,
  type SaveBotDocumentResponse,
  type SendBotMessageRequest,
  type SendBotMessageResponse,
  type StopBotTurnRequest,
  type StopBotTurnResponse,
  type UpdateBotRequest,
  type UpdateBotResponse,
} from "../contract.ts";
import { BotConversationError } from "./bot-conversation-protocol.ts";
import {
  decodeAnswerDecisionCardResponse,
  decodeBotConversationItem,
  decodeBotConversationSummary,
  decodeCreateBotResponse,
  decodeDeleteBotResponse,
  decodeGetBotDocumentResponse,
  decodeGetBotResponse,
  decodeListBotsResponse,
  decodeMarkBotReadResponse,
  decodeReplyDecisionCardResponse,
  decodeSaveBotDocumentResponse,
  decodeSendBotMessageResponse,
  decodeStopBotTurnResponse,
  decodeUpdateBotResponse,
} from "./bots-codec.ts";
import { botConversationReadError } from "./bots-errors.ts";

// Client for `BotsService` in the Runtime. Failures keep their `DaemonRpcError` status and domain
// code, except conversation reads, which report a missing Bot or an unreadable conversation.

export async function listBots(
  rpc: DaemonRpcClient,
  signal?: AbortSignal,
): Promise<ListBotsResponse> {
  const reply = await rpc.unary(BotsService.method.listBots, {}, signal && { signal });
  return decodeListBotsResponse(reply);
}

export async function createBot(
  rpc: DaemonRpcClient,
  request: CreateBotRequest,
  signal?: AbortSignal,
): Promise<CreateBotResponse> {
  const reply = await rpc.unary(
    BotsService.method.createBot,
    {
      name: request.name,
      preset: request.preset,
      avatar: { seed: request.avatar.seed, tone: request.avatar.tone },
      responsibility: request.responsibility ?? "",
      runtime: request.runtime ?? "local",
      agentDriver: request.agentDriver ?? "claude-code",
      ...(request.imports && {
        imports: {
          soul: request.imports.soul ?? "",
          memory: request.imports.memory ?? "",
          agents: request.imports.agents ?? "",
        },
      }),
    },
    signal && { signal },
  );
  return decodeCreateBotResponse(reply);
}

export async function getBot(
  rpc: DaemonRpcClient,
  botId: string,
  signal?: AbortSignal,
): Promise<GetBotResponse> {
  try {
    const reply = await rpc.unary(
      BotsService.method.getBot,
      {
        botId,
        protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
      },
      signal && { signal },
    );
    const response = decodeGetBotResponse(reply);
    if (response.bot.id !== botId) throw new BotConversationError("invalid_response");
    return response;
  } catch (error) {
    throw botConversationReadError(error);
  }
}

/** Reads one conversation of a Bot. Every kind of conversation is read by this call. */
export async function getBotConversation(
  rpc: DaemonRpcClient,
  botId: string,
  conversationId: string,
  signal?: AbortSignal,
): Promise<BotConversationTranscript> {
  try {
    const reply = await rpc.unary(
      BotsService.method.getBotConversation,
      { botId, conversationId },
      signal && { signal },
    );
    const transcript = botConversationTranscriptSchema.parse({
      ...reply,
      items: reply.items.map(decodeBotConversationItem),
      activeTurn: reply.activeTurnJson ? JSON.parse(reply.activeTurnJson) : null,
    });
    if (
      transcript.items.some(
        (item) => item.botId !== botId || item.conversationId !== conversationId,
      ) ||
      (transcript.activeTurn && transcript.activeTurn.conversationId !== conversationId)
    ) {
      throw new BotConversationError("invalid_response");
    }
    return transcript;
  } catch (error) {
    throw botConversationReadError(error);
  }
}

/**
 * The conversations of a Bot with its owner that a list shows: Main first, then the Side
 * conversations by their last message, the archived ones at the end.
 */
export async function listBotConversations(
  rpc: DaemonRpcClient,
  botId: string,
  signal?: AbortSignal,
): Promise<readonly BotConversationSummary[]> {
  try {
    const reply = await rpc.unary(
      BotsService.method.listBotConversations,
      { botId },
      signal && { signal },
    );
    return botConversationListSchema.parse(reply.conversations.map(decodeBotConversationSummary));
  } catch (error) {
    throw botConversationReadError(error);
  }
}

export async function updateBot(
  rpc: DaemonRpcClient,
  request: UpdateBotRequest,
  signal?: AbortSignal,
): Promise<UpdateBotResponse> {
  const reply = await rpc.unary(
    BotsService.method.updateBot,
    {
      botId: request.botId,
      action: request.action,
      name: request.name ?? "",
    },
    signal && { signal },
  );
  return decodeUpdateBotResponse(reply);
}

export async function deleteBot(
  rpc: DaemonRpcClient,
  botId: string,
  signal?: AbortSignal,
): Promise<DeleteBotResponse> {
  const reply = await rpc.unary(BotsService.method.deleteBot, { botId }, signal && { signal });
  return decodeDeleteBotResponse(reply);
}

export async function getBotDocument(
  rpc: DaemonRpcClient,
  botId: string,
  kind: BotDocumentKind,
  signal?: AbortSignal,
): Promise<GetBotDocumentResponse> {
  const reply = await rpc.unary(
    BotsService.method.getBotDocument,
    { botId, kind },
    signal && { signal },
  );
  return decodeGetBotDocumentResponse(reply);
}

export async function saveBotDocument(
  rpc: DaemonRpcClient,
  botId: string,
  kind: BotDocumentKind,
  content: string,
  signal?: AbortSignal,
): Promise<SaveBotDocumentResponse> {
  const reply = await rpc.unary(
    BotsService.method.saveBotDocument,
    { botId, kind, content },
    signal && { signal },
  );
  return decodeSaveBotDocumentResponse(reply);
}

export async function sendBotMessage(
  rpc: DaemonRpcClient,
  request: SendBotMessageRequest,
  signal?: AbortSignal,
): Promise<SendBotMessageResponse> {
  const reply = await rpc.unary(
    BotsService.method.sendBotMessage,
    {
      botId: request.botId,
      conversationId: request.conversationId,
      text: request.text,
      operationId: request.operationId,
      untrustedSource: request.untrustedSource ?? "",
      opensConversation: request.opensConversation ?? false,
    },
    signal && { signal },
  );
  const result = decodeSendBotMessageResponse(reply);
  // A first message that was sent before under another ID is answered with the conversation that
  // it created then, so only a message to a conversation that exists must come back from it.
  if (
    result.bot.id !== request.botId ||
    (!request.opensConversation && result.conversationId !== request.conversationId)
  ) {
    throw new BotConversationError("invalid_response");
  }
  return result;
}

export async function stopBotTurn(
  rpc: DaemonRpcClient,
  request: StopBotTurnRequest,
  signal?: AbortSignal,
): Promise<StopBotTurnResponse> {
  const reply = await rpc.unary(
    BotsService.method.stopBotTurn,
    { botId: request.botId, conversationId: request.conversationId, turnId: request.turnId },
    signal && { signal },
  );
  return decodeStopBotTurnResponse(reply);
}

/** Gives the Bot an empty model context. Doing it twice is harmless. */
export async function startCleanBotContext(
  rpc: DaemonRpcClient,
  botId: string,
  conversationId: string,
  signal?: AbortSignal,
): Promise<void> {
  await rpc.unary(
    BotsService.method.startCleanBotContext,
    { botId, conversationId },
    signal && { signal },
  );
}

export async function markBotRead(
  rpc: DaemonRpcClient,
  botId: string,
  conversationId: string,
  readSeq: number,
  signal?: AbortSignal,
): Promise<MarkBotReadResponse> {
  const reply = await rpc.unary(
    BotsService.method.markBotRead,
    { botId, conversationId, readSeq },
    signal && { signal },
  );
  return decodeMarkBotReadResponse(reply);
}

export async function answerDecisionCard(
  rpc: DaemonRpcClient,
  request: AnswerDecisionCardRequest,
  signal?: AbortSignal,
): Promise<AnswerDecisionCardResponse> {
  const reply = await rpc.unary(
    BotsService.method.answerDecisionCard,
    {
      botId: request.botId,
      cardId: request.cardId,
      expectedVersion: request.expectedVersion,
      answerJson: JSON.stringify(request.answer),
      deviceLabel: request.deviceLabel ?? "",
    },
    signal && { signal },
  );
  return decodeAnswerDecisionCardResponse(reply);
}

export async function replyDecisionCard(
  rpc: DaemonRpcClient,
  request: ReplyDecisionCardRequest,
  signal?: AbortSignal,
): Promise<ReplyDecisionCardResponse> {
  const reply = await rpc.unary(
    BotsService.method.replyDecisionCard,
    {
      botId: request.botId,
      cardId: request.cardId,
      text: request.text,
      operationId: request.operationId,
    },
    signal && { signal },
  );
  return decodeReplyDecisionCardResponse(reply);
}
