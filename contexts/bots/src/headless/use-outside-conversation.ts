import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  getBot,
  getBotConversation,
  startCleanBotContext,
  stopBotTurn,
  type BotConversationStore,
} from "../client.ts";
import type {
  BotConversationTranscript,
  BotReadSnapshotPlaintext,
  OutsideConversation,
} from "../contract.ts";
import { botMutationPolicy, requireLiveBot, type BotActionTarget } from "./bot-actions.ts";
import { botQueryKeys } from "./bot-query-options.ts";
import { freshStartFailure, type FreshStart } from "./fresh-start.ts";
import { useBotConversationContent } from "./use-bot-conversation.ts";

export type OutsideWindow = BotReadSnapshotPlaintext["outsideConversations"][number];

/** The stream of a Bot names its Outside conversations only in a snapshot. Refresh the list while it is on screen, independently of that stream. */
export function useOutsideList(
  target: BotActionTarget,
  botId: string,
  initial: readonly OutsideConversation[],
  offline: boolean,
  refreshOnMount = false,
): readonly OutsideConversation[] {
  const list = useQuery({
    queryKey: [...botQueryKeys.detail(target.environmentKey, botId), "outside", "summaries"],
    enabled: !offline,
    initialData: initial,
    staleTime: Infinity,
    refetchOnMount: refreshOnMount ? "always" : true,
    retry: false,
    queryFn: async ({ signal }) => (await getBot(target.rpc, botId, signal)).outsideConversations,
  });
  return offline ? initial : list.data;
}

/**
 * The open thread has its own read and mutation keys, and shows through the conversation state of
 * the Bot's page. Never send a command to the owner conversation.
 */
export function useOutsideConversation(
  target: BotActionTarget,
  botId: string,
  conversation: BotConversationStore,
  outside: OutsideConversation,
  offline: boolean,
  saved: OutsideWindow | undefined,
): {
  readonly transcript: BotConversationTranscript | undefined;
  readonly loading: boolean;
  readonly failed: boolean;
  readonly retry: () => void;
  readonly stopping: boolean;
  readonly notStopped: boolean;
  readonly stop: () => void;
  readonly freshStart: FreshStart;
} {
  const queries = useQueryClient();
  const { environmentKey, rpc, mutationSignal } = target;
  const key = [...botQueryKeys.detail(environmentKey, botId), "outside", "transcript", outside.id];
  const live = useQuery({
    queryKey: key,
    enabled: !offline,
    retry: false,
    queryFn: ({ signal }) => getBotConversation(rpc, botId, outside.id, signal),
  });
  const read: BotConversationTranscript | undefined = offline
    ? saved && { ...saved, activeTurn: null }
    : live.data;
  const transcript = useBotConversationContent(conversation, outside.id, read);
  const active = transcript?.activeTurn;
  const refresh = () => queries.invalidateQueries({ queryKey: key });
  function requireLive() {
    requireLiveBot(target);
    if (offline || outside.ended) throw new Error("Open a live conversation first.");
  }
  const stop = useMutation({
    ...botMutationPolicy,
    mutationKey: key,
    async mutationFn(turnId: string) {
      requireLive();
      const result = await stopBotTurn(
        rpc,
        { botId, conversationId: outside.id, turnId },
        mutationSignal?.(25_000),
      );
      if (result.status === "failed") throw new Error("Try stopping the Bot again.");
    },
    onSettled: refresh,
  });
  const clean = useMutation({
    ...botMutationPolicy,
    mutationKey: key,
    mutationFn() {
      requireLive();
      return startCleanBotContext(rpc, botId, outside.id, mutationSignal?.(20_000));
    },
    onSettled: refresh,
  });
  const wait = offline ? "offline" : active ? "answering" : null;
  const freshStart: FreshStart = {
    pending: clean.isPending,
    waiting: wait !== null,
    problem: wait ?? (clean.isError ? freshStartFailure(clean.error) : null),
    reset: clean.reset,
    start(onDone) {
      if (!wait && !clean.isPending) clean.mutate(undefined, { onSuccess: onDone });
    },
  };
  return {
    transcript,
    loading: !offline && live.isPending,
    failed: !offline && live.isError,
    retry: () => live.refetch(),
    stopping: stop.isPending,
    notStopped: stop.isError && stop.variables === active?.turnId,
    stop() {
      if (active && !stop.isPending) stop.mutate(active.turnId);
    },
    freshStart,
  };
}
