import { useMutation, useQueryClient, type UseMutationResult } from "@tanstack/react-query";

import {
  correctDelegatedAnswer,
  deleteBot,
  markBotRead,
  saveBotDocument,
  sendBotMessage,
  startCleanBotContext,
  stopBotTurn,
  updateBot,
  updateBotPolicy,
  type BotConversationStore,
} from "../client.ts";
import type { BotConversationViewState } from "../client/conversation-reducer.ts";
import type {
  BotDocumentKind,
  BotSummary,
  UpdateBotPolicyRequest,
  UpdateBotRequest,
} from "../contract.ts";
import {
  addBotMessage,
  applyBotWrite,
  botActions,
  botMutationPolicy,
  newerBot,
  requireLiveBot,
  upsertBotEntry,
  type BotActions,
  type BotActionTarget,
} from "./bot-actions.ts";
import { botMutationScope, patchBotCatalog } from "./bot-cache.ts";
import { botQueryKeys } from "./bot-query-options.ts";

interface SaveDocumentInput {
  readonly kind: BotDocumentKind;
  readonly content: string;
}
interface CorrectionInput {
  readonly delegatedAnswerId: string;
  readonly correction: string;
}
type ActionMutation<
  T extends (...args: never[]) => Promise<unknown>,
  Variables = Parameters<T>[0],
> = UseMutationResult<Awaited<ReturnType<T>>, Error, Variables>;

export interface BotMutations {
  readonly sendMessage: ActionMutation<typeof sendBotMessage, string>;
  readonly stopTurn: ActionMutation<typeof stopBotTurn, string>;
  readonly markRead: ActionMutation<typeof markBotRead, number>;
  readonly updateBot: ActionMutation<typeof updateBot, Omit<UpdateBotRequest, "botId">>;
  readonly saveDocument: ActionMutation<typeof saveBotDocument, SaveDocumentInput>;
  readonly deleteBot: ActionMutation<typeof deleteBot, void>;
  readonly startFresh: ActionMutation<typeof startCleanBotContext, void>;
  readonly answerDecision: ActionMutation<BotActions["answer"]>;
  readonly replyDecision: ActionMutation<
    BotActions["reply"],
    Omit<Parameters<BotActions["reply"]>[0], "operationId">
  >;
  readonly correctDelegated: ActionMutation<typeof correctDelegatedAnswer, CorrectionInput>;
  readonly updateTask: ActionMutation<BotActions["updateTask"]>;
  readonly updatePolicy: ActionMutation<
    typeof updateBotPolicy,
    Omit<UpdateBotPolicyRequest, "botId">
  >;
  readonly openPreview: ActionMutation<BotActions["preview"]>;
  readonly fetchProofDiff: (proofId: string, filePath?: string) => ReturnType<BotActions["diff"]>;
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
  const write = (
    bot: BotSummary,
    patch?: (view: BotConversationViewState) => BotConversationViewState,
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
    sendMessage: useMutation({
      ...policy,
      mutationFn(text: string) {
        requireLive();
        return sendBotMessage(
          rpc,
          { botId, text, operationId: operationId() },
          mutationSignal?.(25_000),
        );
      },
      onSuccess: (response) => write(response.bot, (view) => addBotMessage(view, response)),
    }),
    stopTurn: useMutation({
      ...policy,
      async mutationFn(turnId: string): ReturnType<typeof stopBotTurn> {
        let result: Awaited<ReturnType<typeof stopBotTurn>>;
        try {
          requireLive();
          result = await stopBotTurn(rpc, { botId, turnId }, mutationSignal?.(25_000));
        } catch {
          throw new Error("Stop didn't take effect: could not reach the Bot.");
        }
        if (result.status === "failed") {
          const reasons = {
            starting: "the Bot is still starting. Try again.",
            finished: "the turn ended before it could be stopped.",
            still_working: "the Bot is still working. Try again.",
            unavailable: "the Bot could not stop this turn. Try again.",
          };
          throw new Error(`Stop didn't take effect: ${reasons[result.reason]}`);
        }
        return result;
      },
    }),
    markRead: useMutation({
      ...policy,
      mutationFn(readSeq: number) {
        requireLive();
        return markBotRead(rpc, botId, readSeq, mutationSignal?.(10_000));
      },
      onSuccess: (response) => write(response.bot),
    }),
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
        conversation.patch((view) => ({ ...view, deleted: true, activeTurn: null }));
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
      mutationFn() {
        requireLive();
        return startCleanBotContext(rpc, botId, mutationSignal?.(20_000));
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
    correctDelegated: useMutation({
      ...policy,
      mutationFn(input: CorrectionInput) {
        requireLive();
        return correctDelegatedAnswer(rpc, { botId, ...input }, mutationSignal?.(25_000));
      },
      onSuccess: (response) =>
        write(response.bot, (view) => ({
          ...view,
          delegatedAnswers: upsertBotEntry(view.delegatedAnswers, response.delegatedAnswer),
        })),
    }),
    updateTask: useMutation({
      ...policy,
      mutationFn: (request: Parameters<BotActions["updateTask"]>[0]) => actions.updateTask(request),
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
    fetchProofDiff: (proofId, filePath) =>
      actions.diff({ proofId, ...(filePath !== undefined && { filePath }) }),
  };
}
