import { useStore } from "@sigo/state/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import {
  createBotConversationStore,
  readBotSnapshot,
  runBotStream,
  type BotConversationRead,
  type BotConversationState,
  type BotConversationStore,
} from "../client.ts";
import {
  asBotResponse,
  patchBotCatalog,
  registerBotClientResource,
  setBotCatalog,
} from "./bot-cache.ts";
import {
  botDetailQueryOptions,
  botQueryKeys,
  syncBotSnapshotKey,
  type BotEnvironmentClient,
} from "./bot-query-options.ts";

interface ConversationLease {
  readonly key: string;
  readonly conversation: BotConversationStore;
}

export function useBotConversationSelector<T>(
  conversation: BotConversationStore,
  selector: (state: BotConversationState) => T,
): T {
  return useStore(conversation.store, selector);
}

export interface BotConversationSubscription extends BotConversationState {
  readonly conversation: BotConversationStore;
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly loadEarlierMessages: () => Promise<void>;
}

export function useBotConversationSubscription(
  client: BotEnvironmentClient,
  botId: string,
  { active = true, avoidWake = false }: { readonly active?: boolean; readonly avoidWake?: boolean },
): BotConversationSubscription {
  const queryClient = useQueryClient();
  const identity = JSON.stringify([client.environmentKey, botId, avoidWake]);
  const [lease, setLease] = useState<ConversationLease>(() => ({
    key: identity,
    conversation: createBotConversationStore(botId),
  }));
  let current = lease;
  if (lease.key !== identity) {
    current = { key: identity, conversation: createBotConversationStore(botId) };
    setLease(current);
  }
  const { conversation } = current;
  const state = useBotConversationSelector(conversation, (value) => value);
  const query = useQuery({
    ...botDetailQueryOptions(client, botId, avoidWake, () => conversation.store.getState().online),
    enabled: active,
  });

  useEffect(() => {
    if (active && query.data) conversation.applyRead(query.data);
  }, [active, conversation, query.data]);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const unregister = registerBotClientResource(queryClient, {
      environmentKey: client.environmentKey,
      botId,
      conversation,
      cleanup() {
        controller.abort();
        conversation.reset();
      },
    });
    if (avoidWake) return unregister;
    const detailKey = [...botQueryKeys.detail(client.environmentKey, botId), "live"];
    let fallbackGeneration = 0;
    void runBotStream(client.transport, {
      botId,
      signal: controller.signal,
      onEvent(event) {
        if (event.kind === "heartbeat") return;
        if (event.kind === "snapshot" && event.environmentId !== client.environmentId) return;
        const before = conversation.store.getState();
        conversation.apply(event);
        const after = conversation.store.getState();
        if (event.kind === "snapshot" && after.online) {
          fallbackGeneration++;
          void queryClient.cancelQueries({ queryKey: detailKey, exact: true });
          syncBotSnapshotKey(client);
        }
        if (event.kind === "snapshot" || event.kind === "bots_updated") {
          setBotCatalog(queryClient, client.environmentKey, {
            environmentId: client.environmentId,
            revision: event.revision,
            bots: event.bots,
            queuedCount: 0,
            quotaExhausted: false,
            source: "live",
          });
        }
        if (event.kind === "bot_deleted" && event.botId === botId) {
          patchBotCatalog(queryClient, client.environmentKey, { deletedId: botId });
          queryClient.removeQueries({
            queryKey: botQueryKeys.detail(client.environmentKey, botId),
          });
        } else if (event.kind !== "turn_delta" && after.view !== before.view) {
          const response = asBotResponse(after.view);
          if (response && after.read?.source !== "snapshot") {
            queryClient.setQueryData<BotConversationRead>(detailKey, {
              source: "live",
              conversation: response,
            });
          }
        }
      },
      onDisconnect() {
        conversation.disconnect();
        const generation = ++fallbackGeneration;
        void readBotSnapshot(client.snapshots, client.environmentId, botId).then(
          (read) => {
            if (!controller.signal.aborted && generation === fallbackGeneration)
              conversation.applyRead(read);
          },
          () => undefined,
        );
      },
    });
    return () => {
      unregister();
      controller.abort();
      conversation.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the lease identity binds one environment and snapshot source; adapters are recreated by the shell.
  }, [active, avoidWake, botId, conversation, queryClient]);

  return {
    ...state,
    conversation,
    isLoading:
      active && !state.read && !state.view.deleted && (query.isPending || query.data !== undefined),
    isError: active && query.isError && !state.read,
    loadEarlierMessages: () => conversation.loadEarlier(client.snapshots, client.environmentId),
  };
}
