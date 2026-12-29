import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
  type UseMutationResult,
} from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import {
  getBotConversation,
  markBotRead,
  sendBotMessage,
  stopBotTurn,
  type BotConversationStore,
} from "../client.ts";
import type { BotConversationTranscript } from "../contract.ts";
import { botMutationPolicy, requireLiveBot, type BotActionTarget } from "./bot-actions.ts";
import { botMutationScope, patchBotCatalog } from "./bot-cache.ts";
import { botQueryKeys } from "./bot-query-options.ts";
import { useBotConversationContent } from "./use-bot-conversation.ts";

/**
 * One hit owns both the transcript and all three commands, including while Main is busy. It shows
 * through the conversation state of the Bot's page.
 */
export function useRoutineConversation(
  target: BotActionTarget,
  botId: string,
  conversation: BotConversationStore,
  conversationId: string,
  online: boolean,
  newOperationId: () => string,
): {
  /** The read of the conversation: whether it is there yet, and how to ask again. */
  readonly transcript: UseQueryResult<BotConversationTranscript>;
  /** What to show: the read, and what the stream of the Bot's page added since. */
  readonly content: BotConversationTranscript | undefined;
  readonly send: UseMutationResult<Awaited<ReturnType<typeof sendBotMessage>>, Error, string>;
  readonly stop: UseMutationResult<void, Error, string>;
} {
  const cache = useQueryClient();
  const { environmentKey, rpc, mutationSignal } = target;
  const key = [...botQueryKeys.detail(environmentKey, botId), "routine", conversationId];
  const transcript = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => getBotConversation(rpc, botId, conversationId, signal),
    enabled: online,
    refetchInterval: (query) => (query.state.data?.activeTurn ? 2000 : 15000),
  });
  const policy = { ...botMutationPolicy, mutationKey: key };
  function checkLive() {
    if (!online) throw new Error("Open the conversation when the computer is online.");
    requireLiveBot(target);
  }
  const current = botMutationScope(cache, environmentKey);
  const refresh = () => cache.invalidateQueries({ queryKey: key });
  const send = useMutation({
    ...policy,
    mutationFn(text: string) {
      checkLive();
      return sendBotMessage(
        rpc,
        { botId, conversationId, text, operationId: newOperationId() },
        mutationSignal?.(25000),
      );
    },
    onSettled: refresh,
  });
  const stop = useMutation({
    ...policy,
    async mutationFn(turnId: string) {
      checkLive();
      const result = await stopBotTurn(
        rpc,
        { botId, conversationId, turnId },
        mutationSignal?.(25000),
      );
      if (result.status === "failed") throw new Error("Try stopping the Bot again.");
    },
    onSettled: refresh,
  });
  const { mutate: mark } = useMutation({
    ...policy,
    mutationFn(seq: number) {
      checkLive();
      return markBotRead(rpc, botId, conversationId, seq, mutationSignal?.(10000));
    },
    onSuccess: ({ bot }) => {
      if (current()) patchBotCatalog(cache, environmentKey, bot);
    },
  });
  const content = useBotConversationContent(conversation, conversationId, transcript.data);
  const latest = content?.items.at(-1)?.seq;
  const marked = useRef<{ conversationId: string; seq: number } | null>(null);
  useEffect(() => {
    if (
      !online ||
      !latest ||
      (marked.current?.conversationId === conversationId && marked.current.seq >= latest)
    )
      return;
    const boundary = { conversationId, seq: latest };
    marked.current = boundary;
    mark(latest, {
      onError: () => {
        if (marked.current === boundary) marked.current = null;
      },
    });
  }, [online, conversationId, latest, mark, transcript.dataUpdatedAt]);
  return { transcript, content, send, stop };
}
