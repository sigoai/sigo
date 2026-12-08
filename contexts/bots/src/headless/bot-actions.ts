import type { QueryClient } from "@tanstack/react-query";

import {
  answerDecisionCard,
  createBot,
  getProofDiff,
  mergeBotItems,
  openLivePreview,
  replyDecisionCard,
  updateBotTask,
  wakeLivePreview,
  type BotConversationRead,
  type BotConversationStore,
} from "../client.ts";
import type { BotConversationViewState } from "../client/conversation-reducer.ts";
import type {
  AnswerDecisionCardRequest,
  AnswerDecisionCardResponse,
  BotConversationItem,
  BotDecisionCardView,
  BotSummary,
  CreateBotRequest,
  GetProofDiffRequest,
  GetProofDiffResponse,
  OpenLivePreviewRequest,
  ReplyDecisionCardRequest,
  UpdateBotTaskRequest,
} from "../contract.ts";
import {
  asBotResponse,
  botMutationScope,
  openBotConversations,
  patchBotCatalog,
} from "./bot-cache.ts";
import { botQueryKeys, type BotEnvironmentClient } from "./bot-query-options.ts";

export interface BotActionTarget extends BotEnvironmentClient {
  readonly avoidWake?: boolean | undefined;
  readonly mutationSignal?: ((timeout: number) => AbortSignal) | undefined;
}

export const botMutationPolicy: { readonly retry: false; readonly networkMode: "always" } = {
  retry: false,
  networkMode: "always",
};

export class BotReadOnlyError extends Error {
  constructor() {
    super("This Bot conversation is offline.");
    this.name = "BotReadOnlyError";
  }
}

export function requireLiveBot(target: BotActionTarget, conversation?: BotConversationStore): void {
  if (target.avoidWake || conversation?.store.getState().read?.source === "snapshot") {
    throw new BotReadOnlyError();
  }
}

export function upsertBotEntry<T extends { readonly id: string }>(
  entries: readonly T[],
  entry: T,
): readonly T[] {
  return entries.some((previous) => previous.id === entry.id)
    ? entries.map((previous) => (previous.id === entry.id ? entry : previous))
    : [...entries, entry];
}

export function applyDecisionResult(
  state: BotConversationViewState,
  response: AnswerDecisionCardResponse,
): BotConversationViewState {
  const card = response.card;
  if (!card) return state;
  const existing = state.decisionCards.find((entry) => entry.id === card.id);
  const decisionCards: readonly BotDecisionCardView[] =
    existing && existing.version > card.version
      ? state.decisionCards
      : upsertBotEntry(state.decisionCards, card);
  return {
    ...state,
    decisionCards,
    ...(response.ok && {
      bot: newerBot(state.bot, response.bot),
      tasks: response.task ? upsertBotEntry(state.tasks, response.task) : state.tasks,
    }),
  };
}

export function newerBot(current: BotSummary | undefined, next: BotSummary): BotSummary {
  return current && current.updatedAt > next.updatedAt ? current : next;
}

export function addBotMessage(
  state: BotConversationViewState,
  response: { readonly bot: BotSummary; readonly userItem: BotConversationItem },
): BotConversationViewState {
  return {
    ...state,
    bot: newerBot(state.bot, response.bot),
    items: state.items.some((item) => item.seq === response.userItem.seq)
      ? state.items
      : mergeBotItems([response.userItem], state.items),
  };
}

export function applyBotWrite(
  client: QueryClient,
  environmentKey: string,
  botId: string,
  patch: (view: BotConversationViewState) => BotConversationViewState,
  conversation?: BotConversationStore,
): void {
  const views = new Set(openBotConversations(client, environmentKey, botId));
  if (conversation) views.add(conversation);
  for (const view of views) view.patch(patch);
  client.setQueryData<BotConversationRead>(
    [...botQueryKeys.detail(environmentKey, botId), "live"],
    (read) => {
      const current = read?.source === "live" ? read.conversation : undefined;
      const updated =
        conversation?.store.getState().read?.source === "live"
          ? conversation.store.getState().view
          : current && patch({ ...current, deleted: false });
      const response = updated && asBotResponse(updated);
      return response ? { source: "live", conversation: response } : read;
    },
  );
}

function invalidateInbox(client: QueryClient, key: string): void {
  void client.invalidateQueries(
    { queryKey: botQueryKeys.inbox(key), exact: true },
    { cancelRefetch: false },
  );
}

/** Shared commands for a single Bot, used by conversations and by Inbox actions. */
export function botActions(
  client: QueryClient,
  target: BotActionTarget,
  botId: string,
  conversation?: BotConversationStore,
): BotActions {
  const { transport, environmentKey, mutationSignal } = target;
  const current = botMutationScope(client, environmentKey);
  const write = (
    patch: (view: BotConversationViewState) => BotConversationViewState,
    bot?: BotSummary,
  ) => {
    if (!current()) return;
    applyBotWrite(client, environmentKey, botId, patch, conversation);
    if (bot) patchBotCatalog(client, environmentKey, bot);
  };
  return {
    async answer(request) {
      requireLiveBot(target, conversation);
      const response = await answerDecisionCard(
        transport,
        { ...request, botId },
        mutationSignal?.(25_000),
      );
      write((view) => applyDecisionResult(view, response), response.ok ? response.bot : undefined);
      if (current()) invalidateInbox(client, environmentKey);
      return response;
    },
    async reply(request) {
      requireLiveBot(target, conversation);
      const response = await replyDecisionCard(
        transport,
        { ...request, botId },
        mutationSignal?.(25_000),
      );
      write((view) => addBotMessage(view, response), response.bot);
      return response;
    },
    async updateTask(request) {
      requireLiveBot(target, conversation);
      const response = await updateBotTask(
        transport,
        { ...request, botId },
        mutationSignal?.(25_000),
      );
      write(
        (view) => ({
          ...view,
          bot: newerBot(view.bot, response.bot),
          tasks: upsertBotEntry(view.tasks, response.task),
        }),
        response.bot,
      );
      if (current()) invalidateInbox(client, environmentKey);
      return response;
    },
    async preview({ proofId, wake }) {
      if (!wake) requireLiveBot(target, conversation);
      const response = await (wake
        ? wakeLivePreview(transport, botId, proofId, mutationSignal?.(30_000))
        : openLivePreview(transport, { botId, proofId }, mutationSignal?.(25_000)));
      if (wake && !target.avoidWake && conversation?.store.getState().read?.source !== "snapshot") {
        if (current()) invalidateInbox(client, environmentKey);
      }
      return response;
    },
    async diff(request) {
      requireLiveBot(target, conversation);
      return getProofDiff(transport, { ...request, botId }, mutationSignal?.(25_000));
    },
  };
}

export interface BotActions {
  answer(request: Omit<AnswerDecisionCardRequest, "botId">): ReturnType<typeof answerDecisionCard>;
  reply(request: Omit<ReplyDecisionCardRequest, "botId">): ReturnType<typeof replyDecisionCard>;
  updateTask(request: Omit<UpdateBotTaskRequest, "botId">): ReturnType<typeof updateBotTask>;
  preview(
    request: Pick<OpenLivePreviewRequest, "proofId"> & { readonly wake?: boolean | undefined },
  ): ReturnType<typeof openLivePreview>;
  diff(request: Omit<GetProofDiffRequest, "botId">): Promise<GetProofDiffResponse>;
}

export async function createBotOnEnvironment(
  client: QueryClient,
  target: BotActionTarget,
  request: CreateBotRequest,
): ReturnType<typeof createBot> {
  requireLiveBot(target);
  const current = botMutationScope(client, target.environmentKey);
  const created = await createBot(target.transport, request, target.mutationSignal?.(25_000));
  if (!current()) return created;
  client.setQueryData<BotConversationRead>(
    [...botQueryKeys.detail(target.environmentKey, created.bot.id), "live"],
    {
      source: "live",
      conversation: {
        ...created,
        tasks: [],
        decisionCards: [],
        delegatedAnswers: [],
        proofs: [],
        activeTurn: null,
      },
    },
  );
  patchBotCatalog(client, target.environmentKey, created.bot);
  return created;
}
