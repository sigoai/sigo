import { z } from "zod";

import { getBot, getBotConversation } from "../../../contexts/bots/src/client.ts";
import {
  activeBotTurnSchema,
  botConversationItemSchema,
  getBotResponseSchema,
} from "../../../contexts/bots/src/contract.ts";
import type { DaemonRpcClient } from "../../../packages/daemon-protocol/src/index.ts";

/** A Bot together with its Main conversation: what the route of `BOT_API_PATHS.get` answers. */
export const botWithMainSchema = getBotResponseSchema.and(
  z.object({
    items: z.array(botConversationItemSchema),
    activeTurn: activeBotTurnSchema.nullable(),
  }),
);

/**
 * Reads a Bot and its Main conversation as the product does, with two calls: `GetBot`, then
 * `GetBotConversation` for the conversation that the Bot names. A spec that looks at another
 * conversation asks `BOT_API_PATHS.conversation` for it.
 */
export async function readBotWithMain(rpc: DaemonRpcClient, botId: string, signal?: AbortSignal) {
  const bot = await getBot(rpc, botId, signal);
  const main = await getBotConversation(rpc, botId, bot.bot.ownerConversationId, signal);
  return { ...bot, items: main.items, activeTurn: main.activeTurn };
}
