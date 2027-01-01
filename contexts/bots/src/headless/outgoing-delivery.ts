import { DOMAIN_CODES, isDaemonRpcError } from "@sigo/daemon-protocol";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent } from "react";

import { getBotConversation, sendBotMessage } from "../client.ts";
import { notSentReason } from "../client/bots-errors.ts";
import { isUnderWay } from "../client/outgoing-messages.ts";
import {
  asksWhetherWanted,
  type BotConversationItem,
  type BotConversationTranscript,
  type OutgoingMessage,
  type SendBotMessageResponse,
} from "../contract.ts";
import { addBotItem, addBotMessage, applyBotWrite, type BotActionTarget } from "./bot-actions.ts";
import { botMutationScope, patchBotCatalog } from "./bot-cache.ts";
import { botQueryKeys } from "./bot-query-options.ts";

const ANSWER_WITHIN_MS = 25_000;
const TRY_AGAIN_MS = 5_000;
const ENDS_WITHIN_MS = 100;

const now = () => Date.now();

export const operationOf = (item: BotConversationItem): string | undefined =>
  item.kind === "user_message" ? item.operationId : undefined;

/** The computer has a message: its item takes the place of what this device kept. */
function arrived(
  cache: QueryClient,
  { environmentKey, outgoing }: BotActionTarget,
  botId: string,
  message: OutgoingMessage,
  item: BotConversationItem,
  response?: SendBotMessageResponse,
) {
  const { conversationId } = item;
  applyBotWrite(cache, environmentKey, botId, (state) =>
    response ? addBotMessage(state, response) : addBotItem(state, item),
  );
  // The conversation that this message opened shows it at once, and is read behind it.
  const queryKey = botQueryKeys.conversation(environmentKey, botId, conversationId);
  cache.setQueryData<BotConversationTranscript>(queryKey, (read) => {
    if (!read)
      return message.opensConversation
        ? { items: [item], activeTurn: null, compactedThroughSeq: 0 }
        : undefined;
    return read.items.some((each) => each.id === item.id)
      ? read
      : { ...read, items: [...read.items, item] };
  });
  outgoing(botId).arrived(message.operationId, item);
  if (response) patchBotCatalog(cache, environmentKey, response.bot);
  if (!message.opensConversation) void cache.invalidateQueries({ queryKey });
}

/** What became of a try that was cut off. Undefined when the computer does not say. */
async function lookUp(
  { rpc, mutationSignal }: BotActionTarget,
  botId: string,
  { conversationId, operationId }: OutgoingMessage,
): Promise<BotConversationItem | "not_there" | "bot_gone" | undefined> {
  try {
    const signal = mutationSignal?.(ANSWER_WITHIN_MS);
    const { items } = await getBotConversation(rpc, botId, conversationId, signal);
    return items.find((each) => operationOf(each) === operationId) ?? "not_there";
  } catch (error) {
    if (!isDaemonRpcError(error)) return undefined;
    // A conversation that is not there has no messages.
    if (error.domainCode === DOMAIN_CODES.BOT_CONVERSATION_NOT_FOUND) return "not_there";
    return error.domainCode === DOMAIN_CODES.BOT_NOT_FOUND ? "bot_gone" : undefined;
  }
}

/** Sends what waits in one conversation, one after the other in the order it was written, until one does not go. */
async function deliverConversation(
  cache: QueryClient,
  target: BotActionTarget,
  botId: string,
  conversationId: string,
): Promise<void> {
  const outgoing = target.outgoing(botId);
  const current = botMutationScope(cache, target.environmentKey);
  for (;;) {
    const message = outgoing.next(conversationId);
    if (!message || !current()) return;
    const { operationId, text, opensConversation, attachments } = message;
    if (message.progress.state !== "waiting") {
      // Nobody else sends here now, so this try was cut off. The conversation itself tells whether it arrived.
      const found = await lookUp(target, botId, message);
      if (!current()) return;
      if (found === undefined) {
        if (message.progress.state !== "unsure")
          outgoing.progress(operationId, { state: "unsure" });
        return;
      }
      if (found === "bot_gone") outgoing.failed(operationId, "bot_gone");
      else if (found === "not_there") outgoing.progress(operationId, { state: "waiting" });
      else arrived(cache, target, botId, message, found);
      continue;
    }
    if (asksWhetherWanted(message.wantedAt, now())) return;
    outgoing.progress(operationId, { state: "sending", since: now() });
    try {
      const response = await sendBotMessage(
        target.rpc,
        {
          botId,
          conversationId,
          text,
          operationId,
          opensConversation,
          wantedAt: message.wantedAt,
          ...(attachments.length > 0 && { attachmentIds: attachments.map((each) => each.id) }),
        },
        target.mutationSignal?.(ANSWER_WITHIN_MS),
      );
      if (!current()) return;
      arrived(cache, target, botId, message, response.userItem, response);
    } catch (error) {
      const why = notSentReason(error);
      if (why) outgoing.failed(operationId, why);
      else {
        outgoing.progress(operationId, { state: "unsure" });
        return;
      }
    }
  }
}

/** Sends what waits for one Bot. Ends when nothing is left that can go now. */
export async function deliverOutgoing(
  cache: QueryClient,
  target: BotActionTarget,
  botId: string,
): Promise<void> {
  const outgoing = target.outgoing(botId);
  const conversations = new Set(
    outgoing.store
      .getState()
      .messages.filter(isUnderWay)
      .map(({ conversationId }) => conversationId),
  );
  await Promise.all(
    [...conversations].map(async (id) => {
      const deliver = () => outgoing.alone(id, () => deliverConversation(cache, target, botId, id));
      if (await deliver()) return;
      // The try before this one may have been about to end, and have missed what was written since.
      await new Promise((resolve) => setTimeout(resolve, ENDS_WITHIN_MS));
      await deliver();
    }),
  );
}

/** Sends what waits for a Bot while its computer can be reached, and tries again after a try without an answer. */
export function useOutgoingDelivery(
  target: BotActionTarget,
  botId: string,
  { online, waits }: { readonly online: boolean; readonly waits: boolean },
): void {
  const cache = useQueryClient();
  const deliver = useEffectEvent(() => void deliverOutgoing(cache, target, botId));
  const { environmentKey } = target;
  useEffect(() => {
    if (!online || !waits) return;
    deliver();
    const timer = setInterval(() => deliver(), TRY_AGAIN_MS);
    return () => clearInterval(timer);
  }, [online, waits, environmentKey, botId]);
}
