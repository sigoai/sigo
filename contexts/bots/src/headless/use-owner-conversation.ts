import { useShallow, useStore } from "@sigo/state/react";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import {
  getBotConversation,
  markBotRead,
  sendBotMessage,
  stopBotTurn,
  type BotConversationContent,
  type BotConversationStore,
} from "../client.ts";
import type {
  BotConversationTranscript,
  BotMessageInput,
  SendBotMessageResponse,
  StopBotTurnResponse,
} from "../contract.ts";
import { mainConversationSummary } from "../contract/conversation-list-schemas.ts";
import {
  addBotMessage,
  applyBotWrite,
  botMutationPolicy,
  newerBot,
  requireLiveBot,
  type BotActionTarget,
} from "./bot-actions.ts";
import { botMutationScope, patchBotCatalog } from "./bot-cache.ts";
import { botQueryKeys } from "./bot-query-options.ts";
import { useBotConversationContent } from "./use-bot-conversation.ts";

/** Where the messages of a conversation with the owner come from. */
export type OwnerConversationSource =
  /** The read of the Bot holds them: its Main conversation. */
  | "bot"
  /** The conversation is read by itself: a Side or a Routine conversation. */
  | "own"
  /** Nothing is stored yet: the first message opens the conversation under the ID given here. */
  | "new";

export interface OwnerConversationPlace {
  /** Missing until the Bot that names its Main conversation is here. */
  readonly id: string | undefined;
  readonly source: OwnerConversationSource;
}

export interface OwnerConversation {
  /** What to show: the read, and what the stream of the Bot's page added since. */
  readonly content: BotConversationContent | undefined;
  readonly loading: boolean;
  /** Nothing could be read. A read that fails behind what is shown is tried again by itself. */
  readonly failed: boolean;
  readonly retry: () => void;
  /** The answer names the conversation of the message: a first message may land in one that it opened before. */
  readonly send: UseMutationResult<SendBotMessageResponse, Error, BotMessageInput>;
  readonly stop: UseMutationResult<StopBotTurnResponse, Error, string>;
}

const STOP_FAILURES = {
  starting: "the Bot is still starting. Try again.",
  finished: "the turn ended before it could be stopped.",
  still_working: "the Bot is still working. Try again.",
  unavailable: "the Bot could not stop this turn. Try again.",
};

/**
 * Reads one conversation of a Bot with its owner and sends in it, by its ID: the Main
 * conversation, a Side conversation or a Routine conversation. It shows through the conversation
 * state of the Bot's page, and what the owner looks at is marked read.
 */
export function useOwnerConversation(
  target: BotActionTarget,
  botId: string,
  conversation: BotConversationStore,
  { id, source }: OwnerConversationPlace,
  {
    online,
    newOperationId,
    reading = true,
    main,
    saved,
    onOpened,
  }: {
    readonly online: boolean;
    readonly newOperationId: () => string;
    /** Whether the owner looks at this conversation now. */
    readonly reading?: boolean;
    /** The Main conversation, from the read of the Bot that its page makes. */
    readonly main?: BotConversationContent | undefined;
    /** What this device keeps of the conversation, for when the computer is away. */
    readonly saved?: BotConversationContent | undefined;
    /** The first message of a new conversation arrived, and the conversation has this ID. */
    readonly onOpened?: ((conversationId: string) => void) | undefined;
  },
): OwnerConversation {
  const cache = useQueryClient();
  const { environmentKey, rpc, mutationSignal } = target;
  const key = botQueryKeys.conversation(environmentKey, botId, id ?? "");
  const own = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => getBotConversation(rpc, botId, id ?? "", signal),
    enabled: online && source === "own" && id !== undefined,
    retry: false,
    refetchInterval: (query) => (query.state.data?.activeTurn ? 2000 : 15000),
  });
  let read: BotConversationContent | undefined;
  if (source === "bot") read = main;
  else if (source === "own") read = online ? own.data : saved;
  const content = useBotConversationContent(conversation, id ?? "", read);

  const current = botMutationScope(cache, environmentKey);
  const policy = { ...botMutationPolicy, mutationKey: key };
  const conversationId = () => {
    if (!id) throw new Error("Open the Bot conversation first.");
    return id;
  };
  const refresh = () => {
    if (source === "own") void cache.invalidateQueries({ queryKey: key });
  };
  /** A first message that is sent again is the same message, so the conversation opens once. */
  const opening = useRef<{ readonly said: string; readonly operationId: string }>(undefined);
  const send = useMutation({
    ...policy,
    async mutationFn(message: BotMessageInput) {
      requireLiveBot(target, conversation);
      const opens = source === "new";
      const said = JSON.stringify([message.text, message.attachmentIds ?? []]);
      const again = opens && opening.current?.said === said ? opening.current : undefined;
      const operationId = again?.operationId ?? message.operationId ?? newOperationId();
      if (opens) opening.current = { said, operationId };
      const response = await sendBotMessage(
        rpc,
        {
          ...message,
          botId,
          conversationId: conversationId(),
          operationId,
          opensConversation: opens,
        },
        mutationSignal?.(25_000),
      );
      opening.current = undefined;
      return response;
    },
    onSuccess(response) {
      if (!current()) return;
      applyBotWrite(
        cache,
        environmentKey,
        botId,
        (state) => addBotMessage(state, response),
        conversation,
      );
      patchBotCatalog(cache, environmentKey, response.bot);
      // The conversation that this message opened shows it at once, and is read behind it.
      if (source === "new") {
        cache.setQueryData<BotConversationTranscript>(
          botQueryKeys.conversation(environmentKey, botId, response.conversationId),
          (read) =>
            read ?? { items: [response.userItem], activeTurn: null, compactedThroughSeq: 0 },
        );
        onOpened?.(response.conversationId);
      }
    },
    onSettled: refresh,
  });
  const stop = useMutation({
    ...policy,
    async mutationFn(turnId: string) {
      let result: StopBotTurnResponse;
      try {
        requireLiveBot(target, conversation);
        result = await stopBotTurn(
          rpc,
          { botId, conversationId: conversationId(), turnId },
          mutationSignal?.(25_000),
        );
      } catch {
        throw new Error("Stop didn't take effect: could not reach the Bot.");
      }
      if (result.status === "failed") {
        throw new Error(`Stop didn't take effect: ${STOP_FAILURES[result.reason]}`);
      }
      return result;
    },
    onSettled: refresh,
  });
  const { mutate: mark } = useMutation({
    ...policy,
    mutationFn(readSeq: number) {
      requireLiveBot(target, conversation);
      return markBotRead(rpc, botId, conversationId(), readSeq, mutationSignal?.(10_000));
    },
    onSuccess({ bot }) {
      if (!current()) return;
      applyBotWrite(
        cache,
        environmentKey,
        botId,
        (state) => ({ ...state, bot: newerBot(state.bot, bot) }),
        conversation,
      );
      patchBotCatalog(cache, environmentKey, bot);
    },
  });

  // The list says how far a conversation was read. A Routine conversation is in no list, so there
  // the last message that is shown is the mark.
  const listed = useStore(
    conversation.store,
    useShallow(({ live }) => {
      const summary =
        live.conversationList.find((entry) => entry.id === id) ??
        (live.bot && live.bot.ownerConversationId === id
          ? mainConversationSummary(live.bot)
          : undefined);
      return summary && { lastMessageSeq: summary.lastMessageSeq, readSeq: summary.readSeq };
    }),
  );
  const shown = content?.items.at(-1)?.seq;
  let latest: number | undefined;
  if (listed) latest = listed.lastMessageSeq > listed.readSeq ? listed.lastMessageSeq : undefined;
  else if (source === "own") latest = shown;
  const marked = useRef<{ readonly id: string; readonly seq: number }>(undefined);
  useEffect(() => {
    if (!online || !reading || !id || source === "new" || !latest) return;
    if (marked.current?.id === id && marked.current.seq >= latest) return;
    const boundary = { id, seq: latest };
    marked.current = boundary;
    mark(latest, {
      onError: () => {
        if (marked.current === boundary) marked.current = undefined;
      },
    });
  }, [online, reading, id, source, latest, mark]);

  return {
    content,
    loading: online && source === "own" && own.isPending,
    failed: online && source === "own" && own.isError && !content,
    retry: () => void own.refetch(),
    send,
    stop,
  };
}
