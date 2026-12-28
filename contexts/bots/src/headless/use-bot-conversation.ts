import { useShallow, useStore } from "@sigo/state/react";
import { matchQuery, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import {
  BotConversationError,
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
import { botConversationFailure, type BotConversationFailure } from "./bot-conversation-failure.ts";
import {
  botDetailQueryOptions,
  botQueryKeys,
  syncBotSnapshotKey,
  type BotEnvironmentClient,
} from "./bot-query-options.ts";
import { watchBotsProblem } from "./bots-problem-watch.ts";

const EMPTY_PARTS = [] as const;

interface ConversationLease {
  readonly key: string;
  readonly queries: QueryClient;
  readonly conversation: BotConversationStore;
}

export interface BotConversationSubscription extends BotConversationState {
  readonly conversation: BotConversationStore;
  readonly isLoading: boolean;
  readonly failure: BotConversationFailure | null;
  readonly retry: () => void;
  readonly loadEarlierMessages: () => Promise<void>;
}

export function useBotConversationSubscription(
  client: BotEnvironmentClient,
  botId: string,
  {
    active = true,
    avoidWake = false,
    includeLiveReplyParts = true,
    snapshotWhileConnecting = false,
  }: {
    readonly active?: boolean;
    readonly avoidWake?: boolean;
    /** Disable when the renderer subscribes to the active turn's parts separately. */
    readonly includeLiveReplyParts?: boolean;
    /** Show the saved conversation until the computer answers. */
    readonly snapshotWhileConnecting?: boolean;
  },
): BotConversationSubscription {
  const queryClient = useQueryClient();
  const identity = JSON.stringify([client.environmentKey, botId, avoidWake]);
  function createLease(): ConversationLease {
    const key = botDetailQueryOptions(client, botId, avoidWake, () => false).queryKey;
    return {
      key: identity,
      queries: queryClient,
      conversation: createBotConversationStore(botId, () => queryClient.getQueryData(key)),
    };
  }
  const [lease, setLease] = useState(createLease);
  let current = lease;
  if (lease.key !== identity || lease.queries !== queryClient) {
    current = createLease();
    setLease(current);
  }
  const { conversation } = current;
  const [streamFailure, setStreamFailure] = useState<{
    conversation: BotConversationStore;
    error: unknown;
  }>();
  const [retryCount, setRetryCount] = useState(0);
  const selectTurn = useShallow((turn: BotConversationState["view"]["activeTurn"]) =>
    turn && !includeLiveReplyParts ? { ...turn, parts: EMPTY_PARTS } : turn,
  );
  const { online, pages, loadingPage, ...live } = useStore(
    conversation.store,
    useShallow(({ live, online, pages, loadingPage }) => ({
      ...live,
      activeTurn: selectTurn(live.activeTurn),
      online,
      pages,
      loadingPage,
    })),
  );
  const query = useQuery({
    ...botDetailQueryOptions(
      client,
      botId,
      avoidWake,
      () => conversation.store.getState().online,
      snapshotWhileConnecting,
    ),
    enabled: active,
    // Losing or regaining the computer changes the source. Keep this Bot on screen meanwhile: going
    // back to loading would unmount an open document and drop its unsaved text.
    placeholderData: (read, previous) =>
      previous &&
      matchQuery({ queryKey: botQueryKeys.detail(client.environmentKey, botId) }, previous)
        ? read
        : undefined,
  });

  const state = conversation.project(
    { live, online, pages, loadingPage },
    active ? query.data : undefined,
  );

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
    void runBotStream(client.rpc, {
      botId,
      signal: controller.signal,
      // The saved conversation would say that the computer is offline.
      ...watchBotsProblem((problem, error) =>
        setStreamFailure(
          problem && !(error instanceof BotConversationError) ? { conversation, error } : undefined,
        ),
      ),
      onEvent(event) {
        if (event.kind === "heartbeat") return;
        if (event.kind === "snapshot" && event.environmentId !== client.environmentId) return;
        const before = conversation.store.getState();
        conversation.apply(event);
        const after = conversation.store.getState();
        if (event.kind === "snapshot" && after.online) {
          void queryClient.cancelQueries({ queryKey: detailKey, exact: true });
          syncBotSnapshotKey(client);
        }
        if (event.kind === "snapshot" || event.kind === "bots_updated") {
          const outside = {
            queryKey: [...botQueryKeys.detail(client.environmentKey, botId), "outside"],
          };
          void queryClient
            .cancelQueries(outside)
            .then(() => queryClient.invalidateQueries(outside));
          setBotCatalog(queryClient, client.environmentKey, {
            environmentId: client.environmentId,
            revision: event.revision,
            bots: event.bots,
            firstBot: event.firstBot,
            queuedCount: 0,
            quotaExhausted: false,
            source: "live",
          });
          // Sent after every change of a Local Task too. A first read that still runs may be older
          // than the change, and invalidating alone would keep its answer.
          const localTasks = {
            queryKey: botQueryKeys.localTasks(client.environmentKey, botId),
          };
          void queryClient
            .cancelQueries(localTasks)
            .then(() => queryClient.invalidateQueries(localTasks));
        }
        if (event.kind === "bot_deleted" && event.botId === botId) {
          patchBotCatalog(queryClient, client.environmentKey, { deletedId: botId });
          queryClient.removeQueries({
            queryKey: botQueryKeys.detail(client.environmentKey, botId),
          });
        } else if (!event.kind.startsWith("part_") && after.online && after.live !== before.live) {
          const response = asBotResponse(after.live);
          if (response) {
            queryClient.setQueryData<BotConversationRead>(detailKey, {
              source: "live",
              conversation: response,
            });
          }
        }
      },
      onDisconnect(error) {
        const wasOnline = conversation.store.getState().online;
        conversation.disconnect();
        if (error) {
          setStreamFailure({ conversation, error });
          return;
        }
        if (!wasOnline) return;
        const cached = queryClient.getQueryData(detailKey);
        const invalidate = () =>
          void queryClient.invalidateQueries({
            queryKey: detailKey,
            exact: true,
            refetchType: "none",
          });
        invalidate();
        void readBotSnapshot(client.snapshots, client.environmentId, botId).then(
          (read) => {
            if (
              !controller.signal.aborted &&
              !conversation.store.getState().online &&
              queryClient.getQueryData(detailKey) === cached
            ) {
              queryClient.setQueryData(detailKey, read);
              invalidate();
            }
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
  }, [active, avoidWake, botId, conversation, queryClient, retryCount]);

  const streamError = streamFailure?.conversation === conversation ? streamFailure.error : null;
  const queryError =
    query.error instanceof BotConversationError || !state.read ? query.error : null;
  const failure = active
    ? botConversationFailure(state.view.deleted, streamError ?? queryError)
    : null;

  return {
    ...state,
    conversation,
    isLoading: active && !failure && query.isPending && !state.read,
    failure,
    retry() {
      setStreamFailure(undefined);
      setRetryCount((count) => count + 1);
      // A read that hangs would otherwise be joined, not started again.
      void queryClient
        .cancelQueries({
          queryKey: [
            ...botQueryKeys.detail(client.environmentKey, botId),
            avoidWake ? "snapshot" : "live",
          ],
          exact: true,
        })
        .then(() => query.refetch());
    },
    loadEarlierMessages: () => conversation.loadEarlier(client.snapshots, client.environmentId),
  };
}
