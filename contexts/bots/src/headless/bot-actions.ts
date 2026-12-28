import type { QueryClient } from "@tanstack/react-query";

import {
  answerDecisionCard,
  createBot,
  deleteBot,
  mergeBotItems,
  openLivePreview,
  replyDecisionCard,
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
  OpenLivePreviewRequest,
  ReplyDecisionCardRequest,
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
  if (target.avoidWake || conversation?.getState().read?.source === "snapshot") {
    throw new BotReadOnlyError();
  }
}

function upsertBotEntry<T extends { readonly id: string }>(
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
    ...(response.ok && { bot: newerBot(state.bot, response.bot) }),
  };
}

export function newerBot(current: BotSummary | undefined, next: BotSummary): BotSummary {
  return current && current.updatedAt > next.updatedAt ? current : next;
}

export function addBotMessage(
  state: BotConversationViewState,
  response: { readonly bot: BotSummary; readonly userItem: BotConversationItem },
): BotConversationViewState {
  if (response.userItem.conversationId !== response.bot.ownerConversationId) return state;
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
      const updated = current && patch({ ...current, deleted: false });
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
  const { rpc, environmentKey, mutationSignal } = target;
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
        rpc,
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
        rpc,
        { ...request, botId },
        mutationSignal?.(25_000),
      );
      write((view) => addBotMessage(view, response), response.bot);
      return response;
    },
    async preview({ attemptId, wake }) {
      if (!wake) requireLiveBot(target, conversation);
      const response = await (wake
        ? wakeLivePreview(rpc, botId, attemptId, mutationSignal?.(30_000))
        : openLivePreview(rpc, { botId, attemptId }, mutationSignal?.(25_000)));
      if (wake && !target.avoidWake && conversation?.getState().read?.source !== "snapshot") {
        if (current()) invalidateInbox(client, environmentKey);
      }
      return response;
    },
  };
}

export interface BotActions {
  answer(request: Omit<AnswerDecisionCardRequest, "botId">): ReturnType<typeof answerDecisionCard>;
  reply(request: Omit<ReplyDecisionCardRequest, "botId">): ReturnType<typeof replyDecisionCard>;
  preview(
    request: Pick<OpenLivePreviewRequest, "attemptId"> & { readonly wake?: boolean | undefined },
  ): ReturnType<typeof openLivePreview>;
}

export async function createBotOnEnvironment(
  client: QueryClient,
  target: BotActionTarget,
  request: CreateBotRequest,
): ReturnType<typeof createBot> {
  requireLiveBot(target);
  const current = botMutationScope(client, target.environmentKey);
  const created = await createBot(target.rpc, request, target.mutationSignal?.(25_000));
  if (!current()) return created;
  client.setQueryData<BotConversationRead>(
    [...botQueryKeys.detail(target.environmentKey, created.bot.id), "live"],
    {
      source: "live",
      conversation: {
        ...created,
        outsideConversations: [],
        decisionCards: [],
        activeTurn: null,
      },
    },
  );
  patchBotCatalog(client, target.environmentKey, created.bot);
  return created;
}

/** Deletes a Bot. Its conversation says so where it is open, and it leaves every list. */
export async function deleteBotOnEnvironment(
  client: QueryClient,
  target: BotActionTarget,
  botId: string,
): Promise<void> {
  const { environmentKey } = target;
  const current = botMutationScope(client, environmentKey);
  await deleteBot(target.rpc, botId, target.mutationSignal?.(20_000));
  if (!current()) return;
  for (const conversation of openBotConversations(client, environmentKey, botId))
    conversation.patch((view) => ({ ...view, deleted: true, activeTurn: null }));
  client.removeQueries({ queryKey: botQueryKeys.detail(environmentKey, botId) });
  patchBotCatalog(client, environmentKey, { deletedId: botId });
  void client.invalidateQueries({ queryKey: botQueryKeys.inbox(environmentKey), exact: true });
}
