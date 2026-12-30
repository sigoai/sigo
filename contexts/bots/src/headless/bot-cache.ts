import type { ScopeCleanupParticipant } from "@sigo/state/react";
import type { QueryClient } from "@tanstack/react-query";

import {
  createEnvironmentBotsStore,
  upsertBotSummary,
  type EnvironmentBotsStore,
  type BotConversationRead,
  type BotConversationStore,
} from "../client.ts";
import {
  botConversationContent,
  initialBotConversationsState,
  type BotConversationsState,
} from "../client/conversation-reducer.ts";
import type { BotSummary, GetBotResponse } from "../contract.ts";
import { botQueryKeys, type BotCatalogRead } from "./bot-query-options.ts";

const environments = new WeakMap<QueryClient, EnvironmentBotsStore>();

export function environmentBotsFor(client: QueryClient): EnvironmentBotsStore {
  const existing = environments.get(client);
  if (existing) return existing;
  const store = createEnvironmentBotsStore();
  environments.set(client, store);
  return store;
}

export function asBotResponse(
  view: Omit<BotConversationsState, "conversations">,
): GetBotResponse | undefined {
  if (!view.bot || view.deleted) return undefined;
  const { bot, documents, decisionCards, modelReadiness } = view;
  return {
    bot,
    ...(view.routineConversations && { routineConversations: view.routineConversations }),
    outsideConversations: view.outsideConversations,
    documents,
    decisionCards,
    ...(modelReadiness !== undefined && { modelReadiness }),
  };
}

/** A read from the computer as the state that a write changes: the Bot and its Main conversation. */
export function botReadState(
  read: Extract<BotConversationRead, { source: "live" }>,
): BotConversationsState {
  return {
    ...initialBotConversationsState(read.conversation),
    conversationList: read.conversationList ?? [],
    conversations: { [read.conversation.bot.ownerConversationId]: read.main },
  };
}

/** What `state` holds of the Bot and of its Main conversation, as a read from the computer. */
export function asBotRead(state: BotConversationsState): BotConversationRead | undefined {
  const conversation = asBotResponse(state);
  return (
    conversation && {
      source: "live",
      conversation,
      main: botConversationContent(state, conversation.bot.ownerConversationId),
      ...(state.conversationList.length > 0 && { conversationList: state.conversationList }),
    }
  );
}

export function setBotCatalog(
  client: QueryClient,
  environmentKey: string,
  data: BotCatalogRead,
): void {
  client.setQueryData([...botQueryKeys.list(environmentKey), "live"], data);
}

export function patchBotCatalog(
  client: QueryClient,
  environmentKey: string,
  bot: BotSummary | { readonly deletedId: string },
): void {
  const update = (bots: readonly BotSummary[]) =>
    "deletedId" in bot
      ? bots.filter((entry) => entry.id !== bot.deletedId)
      : upsertBotSummary(bots, bot);
  environmentBotsFor(client).patch(environmentKey, update);
  client.setQueryData<BotCatalogRead>([...botQueryKeys.list(environmentKey), "live"], (existing) =>
    existing?.source === "live" ? { ...existing, bots: update(existing.bots) } : existing,
  );
}

interface BotResource {
  readonly environmentKey: string;
  readonly cleanup: () => void;
  readonly botId?: string | undefined;
  readonly conversation?: BotConversationStore | undefined;
}

const resources = new WeakMap<QueryClient, Set<BotResource>>();

export function registerBotClientResource(client: QueryClient, resource: BotResource): () => void {
  let entries = resources.get(client);
  if (!entries) {
    entries = new Set();
    resources.set(client, entries);
  }
  entries.add(resource);
  return () => entries.delete(resource);
}

export function openBotConversations(
  client: QueryClient,
  environmentKey: string,
  botId: string,
): readonly BotConversationStore[] {
  const conversations: BotConversationStore[] = [];
  for (const resource of resources.get(client) ?? []) {
    if (
      resource.environmentKey === environmentKey &&
      resource.botId === botId &&
      resource.conversation
    ) {
      conversations.push(resource.conversation);
    }
  }
  return conversations;
}

const mutationScopes = new WeakMap<QueryClient, Map<string, object>>();

export function botMutationScope(client: QueryClient, environmentKey: string): () => boolean {
  let scopes = mutationScopes.get(client);
  if (!scopes) {
    scopes = new Map();
    mutationScopes.set(client, scopes);
  }
  const token = scopes.get(environmentKey) ?? {};
  scopes.set(environmentKey, token);
  return () => mutationScopes.get(client)?.get(environmentKey) === token;
}

/** Stop Bot I/O and discard scoped projections when the Account or device trust ends. */
export function resetBotClientState(client: QueryClient, environmentKey?: string): void {
  if (environmentKey === undefined) mutationScopes.delete(client);
  else mutationScopes.get(client)?.delete(environmentKey);
  const entries = resources.get(client);
  for (const resource of entries ?? []) {
    if (environmentKey !== undefined && resource.environmentKey !== environmentKey) continue;
    entries?.delete(resource);
    resource.cleanup();
  }
  client.removeQueries({
    predicate: ({ queryKey }) =>
      queryKey[0] === "environment" &&
      queryKey[2] === "bots" &&
      (environmentKey === undefined || queryKey[1] === environmentKey),
  });
  const catalog = environments.get(client);
  if (environmentKey === undefined) catalog?.store.clear();
  else catalog?.store.delete(environmentKey);
}

/** Access cleanup resets Bot I/O and projections for each closed Environment. */
export const botCleanup: ScopeCleanupParticipant = {
  resetEnvironment: (client, environmentKey) => resetBotClientState(client, environmentKey),
};
