import { useMutation, useQueryClient, type UseMutationResult } from "@tanstack/react-query";

import {
  compactBotContext,
  deleteBot,
  saveBotDocument,
  startCleanBotContext,
  undoBotMemoryChange,
  updateBot,
  updateBotPolicy,
  type BotConversationStore,
} from "../client.ts";
import { markBotDeleted, type BotConversationsState } from "../client/conversation-reducer.ts";
import type {
  BotChange,
  BotDocument,
  BotDocumentKind,
  BotSummary,
  UpdateBotPolicyRequest,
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

/** Two tries of two minutes, and the wait for an answer that the same model is writing. */
const SUMMARY_WAIT_MS = 600_000;

interface SaveDocumentInput {
  readonly kind: BotDocumentKind;
  readonly content: string;
}
type ActionMutation<
  T extends (...args: never[]) => Promise<unknown>,
  Variables = Parameters<T>[0],
> = UseMutationResult<Awaited<ReturnType<T>>, Error, Variables>;

/** Words that answer a card. With an `operationId` the caller knows the row of the message that they become. */
type CardReply = Omit<Parameters<BotActions["reply"]>[0], "operationId"> & {
  readonly operationId?: string;
};

/** What is done to the Bot itself. `useOwnerConversation` sends and stops in one of its conversations. */
export interface BotMutations {
  readonly updateBot: ActionMutation<typeof updateBot, BotChange>;
  readonly saveDocument: ActionMutation<typeof saveBotDocument, SaveDocumentInput>;
  /** Takes the id of a memory receipt. */
  readonly undoMemory: ActionMutation<typeof undoBotMemoryChange, string>;
  readonly deleteBot: ActionMutation<typeof deleteBot, void>;
  readonly startFresh: ActionMutation<typeof startCleanBotContext, string | undefined>;
  /** Sums up the older messages of the conversation with this ID. The list says when it worked. */
  readonly sumUp: ActionMutation<typeof compactBotContext, string>;
  readonly answerDecision: ActionMutation<BotActions["answer"]>;
  readonly replyDecision: ActionMutation<BotActions["reply"], CardReply>;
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

  const writeDocument = (saved: { readonly bot: BotSummary; readonly document: BotDocument }) =>
    write(saved.bot, (view) => ({
      ...view,
      documents: [
        ...view.documents.filter((document) => document.kind !== saved.document.kind),
        saved.document,
      ],
    }));

  return {
    updateBot: useMutation({
      ...policy,
      mutationFn(change: BotChange) {
        requireLive();
        return updateBot(rpc, { botId, ...change }, mutationSignal?.(20_000));
      },
      onSuccess: (response) => write(response.bot),
    }),
    saveDocument: useMutation({
      ...policy,
      mutationFn({ kind, content }: SaveDocumentInput) {
        requireLive();
        return saveBotDocument(rpc, botId, kind, content, mutationSignal?.(20_000));
      },
      onSuccess: writeDocument,
    }),
    undoMemory: useMutation({
      ...policy,
      mutationFn(changeId: string) {
        requireLive();
        return undoBotMemoryChange(rpc, botId, changeId, mutationSignal?.(20_000));
      },
      onSuccess: writeDocument,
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
    sumUp: useMutation({
      ...policy,
      mutationFn(conversationId: string) {
        requireLive();
        return compactBotContext(rpc, botId, conversationId, mutationSignal?.(SUMMARY_WAIT_MS));
      },
    }),
    answerDecision: useMutation({
      ...policy,
      mutationFn: (request: Parameters<BotActions["answer"]>[0]) => actions.answer(request),
    }),
    replyDecision: useMutation({
      ...policy,
      mutationFn: (input: CardReply) => actions.reply({ operationId: operationId(), ...input }),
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
