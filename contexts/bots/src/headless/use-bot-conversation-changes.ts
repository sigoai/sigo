import { DOMAIN_CODES, isDaemonRpcError } from "@sigo/daemon-protocol";
import { useMutation, useQueryClient, type UseMutationResult } from "@tanstack/react-query";

import {
  archiveBotConversation,
  deleteBotConversation,
  renameBotConversation,
  type BotConversationStore,
} from "../client.ts";
import { withoutBotConversation } from "../client/conversation-reducer.ts";
import type {
  ArchiveBotConversationResponse,
  BotConversationSummary,
  DeleteBotConversationResponse,
} from "../contract.ts";
import { upsertBotConversation } from "../contract/conversation-list-schemas.ts";
import {
  applyBotWrite,
  BotReadOnlyError,
  botMutationPolicy,
  newerBot,
  requireLiveBot,
  type BotActionTarget,
} from "./bot-actions.ts";
import { botMutationScope, patchBotCatalog } from "./bot-cache.ts";
import { botQueryKeys } from "./bot-query-options.ts";

/** Why a conversation was not renamed, archived or deleted, in words for its owner. */
export function botConversationChangeProblem(error: unknown): string {
  if (error instanceof BotReadOnlyError)
    return "The computer is offline. Try again when it is back.";
  if (!isDaemonRpcError(error)) return "The computer did not reply. Try again.";
  // The computer refuses in words for the owner, such as that only a Side conversation can be deleted.
  const refused =
    error.domainCode === DOMAIN_CODES.BOT_CONVERSATION_NOT_SIDE ||
    error.domainCode === DOMAIN_CODES.BOT_CONVERSATION_NOT_FOUND ||
    error.domainCode === DOMAIN_CODES.INVALID_REQUEST;
  return refused && error.rpcMessage
    ? error.rpcMessage
    : "The computer could not do it. Try again.";
}

/** What the owner does with a Side conversation of a Bot. Each change shows before the stream tells of it. */
export interface BotConversationChanges {
  readonly rename: UseMutationResult<
    BotConversationSummary,
    Error,
    { readonly conversationId: string; readonly title: string }
  >;
  readonly archive: UseMutationResult<ArchiveBotConversationResponse, Error, string>;
  /** Deletes the conversation with its messages and its cards. Its Tasks stay. */
  readonly remove: UseMutationResult<DeleteBotConversationResponse, Error, string>;
}

export function useBotConversationChanges(
  target: BotActionTarget,
  botId: string,
  conversation: BotConversationStore,
): BotConversationChanges {
  const cache = useQueryClient();
  const { environmentKey, rpc, mutationSignal } = target;
  const current = botMutationScope(cache, environmentKey);
  const policy = {
    ...botMutationPolicy,
    mutationKey: [...botQueryKeys.detail(environmentKey, botId), "conversation-changes"],
  };
  const listed = (changed: BotConversationSummary) =>
    applyBotWrite(
      cache,
      environmentKey,
      botId,
      (state) => ({
        ...state,
        conversationList: upsertBotConversation(state.conversationList, changed),
      }),
      conversation,
    );
  const summaryOf = (conversationId: string) =>
    conversation.store.getState().live.conversationList.find(({ id }) => id === conversationId);
  /** Changes the name that the list shows, where the list still shows `from`. */
  const retitle = (
    id: string,
    from: string,
    to: Pick<BotConversationSummary, "title" | "titleSource">,
  ) =>
    applyBotWrite(
      cache,
      environmentKey,
      botId,
      (state) => ({
        ...state,
        conversationList: state.conversationList.map((entry) =>
          entry.id === id && entry.title === from ? { ...entry, ...to } : entry,
        ),
      }),
      conversation,
    );
  const rename = useMutation({
    ...policy,
    mutationFn({ conversationId, title }: { conversationId: string; title: string }) {
      requireLiveBot(target, conversation);
      return renameBotConversation(rpc, { botId, conversationId, title }, mutationSignal?.(10_000));
    },
    // The new name shows at once, and the old one comes back when the computer did not take it.
    onMutate({ conversationId, title }) {
      const before = summaryOf(conversationId);
      if (!before) return undefined;
      retitle(conversationId, before.title, { title, titleSource: "owner" });
      const { title: old, titleSource } = before;
      return { shown: summaryOf(conversationId), old: { title: old, titleSource } };
    },
    // Only a reply was lost when the stream brought this conversation since: that is its name.
    onError(_error, { conversationId, title }, change) {
      if (change && current() && summaryOf(conversationId) === change.shown)
        retitle(conversationId, title, change.old);
    },
    onSuccess(changed) {
      if (current()) listed(changed);
    },
  });
  const archive = useMutation({
    ...policy,
    mutationFn(conversationId: string) {
      requireLiveBot(target, conversation);
      return archiveBotConversation(rpc, { botId, conversationId }, mutationSignal?.(10_000));
    },
    onSuccess({ conversation: changed, bot }) {
      if (!current()) return;
      listed(changed);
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
  const remove = useMutation({
    ...policy,
    mutationFn(conversationId: string) {
      requireLiveBot(target, conversation);
      return deleteBotConversation(rpc, { botId, conversationId }, mutationSignal?.(25_000));
    },
    // Who deletes the conversation takes back what was not sent to it, unless it stays after all.
    onMutate(conversationId) {
      const outgoing = target.outgoing(botId);
      const canceled = outgoing.store
        .getState()
        .messages.filter((message) => message.conversationId === conversationId)
        .map(({ operationId }) => operationId)
        .filter(outgoing.cancel);
      return () => canceled.forEach(outgoing.restore);
    },
    onError: (_error, _conversationId, restore) => restore?.(),
    onSuccess({ bot }, conversationId) {
      if (!current()) return;
      applyBotWrite(
        cache,
        environmentKey,
        botId,
        (state) => withoutBotConversation(state, conversationId, newerBot(state.bot, bot)),
        conversation,
      );
      patchBotCatalog(cache, environmentKey, bot);
      cache.removeQueries({
        queryKey: botQueryKeys.conversation(environmentKey, botId, conversationId),
      });
    },
  });
  return { rename, archive, remove };
}
