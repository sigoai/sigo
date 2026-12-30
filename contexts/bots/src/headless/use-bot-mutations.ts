import { useMutation, useQueryClient, type UseMutationResult } from "@tanstack/react-query";

import {
  deleteBot,
  saveBotDocument,
  startCleanBotContext,
  updateBot,
  updateBotPolicy,
  type BotConversationStore,
} from "../client.ts";
import { markBotDeleted, type BotConversationsState } from "../client/conversation-reducer.ts";
import type {
  BotDocumentKind,
  BotSummary,
  UpdateBotPolicyRequest,
  UpdateBotRequest,
} from "../contract.ts";
import {
  applyBotWrite,
  botActions,
  botMutationPolicy,
  newerBot,
  requireLiveBot,
  type BotActions,
  type BotActionTarget,
} from "./bot-actions.ts";
import { botMutationScope, patchBotCatalog } from "./bot-cache.ts";
import { botQueryKeys } from "./bot-query-options.ts";

interface SaveDocumentInput {
  readonly kind: BotDocumentKind;
  readonly content: string;
}
type ActionMutation<
  T extends (...args: never[]) => Promise<unknown>,
  Variables = Parameters<T>[0],
> = UseMutationResult<Awaited<ReturnType<T>>, Error, Variables>;

/** What is done to the Bot itself. `useOwnerConversation` sends and stops in one of its conversations. */
export interface BotMutations {
  readonly updateBot: ActionMutation<typeof updateBot, Omit<UpdateBotRequest, "botId">>;
  readonly saveDocument: ActionMutation<typeof saveBotDocument, SaveDocumentInput>;
  readonly deleteBot: ActionMutation<typeof deleteBot, void>;
  readonly startFresh: ActionMutation<typeof startCleanBotContext, string | undefined>;
  readonly answerDecision: ActionMutation<BotActions["answer"]>;
  readonly replyDecision: ActionMutation<
    BotActions["reply"],
    Omit<Parameters<BotActions["reply"]>[0], "operationId">
  >;
  readonly updatePolicy: ActionMutation<
    typeof updateBotPolicy,
    Omit<UpdateBotPolicyRequest, "botId">
  >;
  readonly openPreview: ActionMutation<BotActions["preview"]>;
}

export function useBotMutations(
  target: BotActionTarget,
  botId: string,
  conversation: BotConversationStore,
  operationId: () => string,
): BotMutations {
  const client = useQueryClient();
  const { rpc, environmentKey, mutationSignal } = target;
  const actions = botActions(client, target, botId, conversation);
  const current = botMutationScope(client, environmentKey);
  const policy = { ...botMutationPolicy, mutationKey: botQueryKeys.detail(environmentKey, botId) };
  const requireLive = () => requireLiveBot(target, conversation);
  const ownerConversationId = () => {
    const id = conversation.getState().view.bot?.ownerConversationId;
    if (!id) throw new Error("Open the Bot conversation first.");
    return id;
  };
  const write = (
    bot: BotSummary,
    patch?: (state: BotConversationsState) => BotConversationsState,
  ) => {
    if (!current()) return;
    applyBotWrite(
      client,
      environmentKey,
      botId,
      (view) => ({
        ...(patch ? patch(view) : view),
        bot: newerBot(view.bot, bot),
      }),
      conversation,
    );
    patchBotCatalog(client, environmentKey, bot);
  };

  return {
    updateBot: useMutation({
      ...policy,
      mutationFn(request: Omit<UpdateBotRequest, "botId">) {
        requireLive();
        return updateBot(rpc, { botId, ...request }, mutationSignal?.(20_000));
      },
      onSuccess: (response) => write(response.bot),
    }),
    saveDocument: useMutation({
      ...policy,
      mutationFn({ kind, content }: SaveDocumentInput) {
        requireLive();
        return saveBotDocument(rpc, botId, kind, content, mutationSignal?.(20_000));
      },
      onSuccess: (response) =>
        write(response.bot, (view) => ({
          ...view,
          documents: [
            ...view.documents.filter((document) => document.kind !== response.document.kind),
            response.document,
          ],
        })),
    }),
    deleteBot: useMutation({
      ...policy,
      mutationFn() {
        requireLive();
        return deleteBot(rpc, botId, mutationSignal?.(20_000));
      },
      onSuccess() {
        if (!current()) return;
        conversation.patch(markBotDeleted);
        client.removeQueries({ queryKey: botQueryKeys.detail(environmentKey, botId) });
        patchBotCatalog(client, environmentKey, { deletedId: botId });
        void client.invalidateQueries({
          queryKey: botQueryKeys.inbox(environmentKey),
          exact: true,
        });
      },
    }),
    startFresh: useMutation({
      ...policy,
      mutationFn(side: string | undefined) {
        requireLive();
        const conversationId = side ?? ownerConversationId();
        return startCleanBotContext(rpc, botId, conversationId, mutationSignal?.(20_000));
      },
    }),
    answerDecision: useMutation({
      ...policy,
      mutationFn: (request: Parameters<BotActions["answer"]>[0]) => actions.answer(request),
    }),
    replyDecision: useMutation({
      ...policy,
      mutationFn: (input: Omit<Parameters<BotActions["reply"]>[0], "operationId">) =>
        actions.reply({ ...input, operationId: operationId() }),
    }),
    updatePolicy: useMutation({
      ...policy,
      mutationFn(input: Omit<UpdateBotPolicyRequest, "botId">) {
        requireLive();
        return updateBotPolicy(rpc, { botId, ...input }, mutationSignal?.(20_000));
      },
      onSuccess: (response) => write(response.bot),
    }),
    openPreview: useMutation({
      ...policy,
      mutationFn: (request: Parameters<BotActions["preview"]>[0]) => actions.preview(request),
    }),
  };
}
