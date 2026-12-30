import { BotsService, type DaemonRpcClient } from "@sigo/daemon-protocol";

import {
  archiveBotConversationResponseSchema,
  deleteBotConversationResponseSchema,
  type ArchiveBotConversationResponse,
  type BotConversationSummary,
  type BotConversationTarget,
  type DeleteBotConversationResponse,
  type RenameBotConversationRequest,
} from "../contract.ts";
import { BotConversationError } from "./bot-conversation-protocol.ts";
import { decodeBotConversationSummary, decodeBotSummary } from "./bots-codec.ts";

// What the owner does with a Side conversation. A conversation that is not one is refused with
// the domain code `bot_conversation_not_side`, and one that is not there, as after a delete on
// another device, with `bot_conversation_not_found`. A client can show either sentence as it is.

/** Names a Side conversation. A blank title keeps the one it has. */
export async function renameBotConversation(
  rpc: DaemonRpcClient,
  { botId, conversationId, title }: RenameBotConversationRequest,
  signal?: AbortSignal,
): Promise<BotConversationSummary> {
  const reply = await rpc.unary(
    BotsService.method.renameBotConversation,
    { botId, conversationId, title },
    signal && { signal },
  );
  if (!reply.conversation) throw new BotConversationError("invalid_response");
  return decodeBotConversationSummary(reply.conversation);
}

/** Archives a Side conversation. Its next message brings it back; no call does. */
export async function archiveBotConversation(
  rpc: DaemonRpcClient,
  { botId, conversationId }: BotConversationTarget,
  signal?: AbortSignal,
): Promise<ArchiveBotConversationResponse> {
  const reply = await rpc.unary(
    BotsService.method.archiveBotConversation,
    { botId, conversationId },
    signal && { signal },
  );
  if (!reply.conversation || !reply.bot) throw new BotConversationError("invalid_response");
  return archiveBotConversationResponseSchema.parse({
    conversation: decodeBotConversationSummary(reply.conversation),
    bot: decodeBotSummary(reply.bot),
  });
}

/**
 * Deletes a Side conversation with its messages and its cards, and ends the turn that runs in it.
 * Its Tasks stay.
 */
export async function deleteBotConversation(
  rpc: DaemonRpcClient,
  { botId, conversationId }: BotConversationTarget,
  signal?: AbortSignal,
): Promise<DeleteBotConversationResponse> {
  const reply = await rpc.unary(
    BotsService.method.deleteBotConversation,
    { botId, conversationId },
    signal && { signal },
  );
  if (!reply.bot) throw new BotConversationError("invalid_response");
  return deleteBotConversationResponseSchema.parse({
    deleted: reply.deleted,
    bot: decodeBotSummary(reply.bot),
  });
}
