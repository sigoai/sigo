import { useShallow, useStore } from "@sigo/state/react";
import { matchQuery, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import {
  BotConversationError,
  createBotConversationStore,
  projectBotConversation,
  readBotSnapshot,
  runBotStream,
  type BotConversationRead,
  type BotConversationState,
  type BotConversationStore,
} from "../client.ts";
import {
  botConversationContent,
  type BotConversationContent,
} from "../client/conversation-reducer.ts";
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

/**
 * One conversation of a Bot as the shared state shows it: what `read` brought, and what the stream
 * of the Bot's page added since. The running turn has no parts here: the view of the live reply
 * selects them itself, so that a page is not drawn again for each piece of text.
 */
export function useBotConversationContent<Read extends BotConversationContent>(
  conversation: BotConversationStore,
  conversationId: string,
  read: Read | undefined,
): Read | undefined {
  const selectTurn = useShallow((turn: BotConversationContent["activeTurn"]) =>
    turn ? { ...turn, parts: EMPTY_PARTS } : turn,
  );
  const { current, ...streamed } = useStore(
    conversation.store,
    useShallow(({ live, online }) => {
      const { activeTurn, ...content } = botConversationContent(live, conversationId);
      return {
        ...content,
        activeTurn: selectTurn(activeTurn),
        current: online || live.deleted,
      };
    }),
  );
  return read && { ...read, ...projectBotConversation(streamed, read, current) };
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
    error: BotConversationError;
  }>();
  const [retryCount, setRetryCount] = useState(0);
  const selectTurn = useShallow((turn: BotConversationState["view"]["activeTurn"]) =>
    turn && !includeLiveReplyParts ? { ...turn, parts: EMPTY_PARTS } : turn,
  );
  // Only the Main conversation is selected: a reply that streams in another one renders nothing here.
  const { online, pages, loadingPage, items, activeTurn, waits, ...bot } = useStore(
    conversation.store,
    useShallow(({ live, online, pages, loadingPage }) => {
      const { conversations: _conversations, ...bot } = live;
      const main = botConversationContent(live, live.bot?.ownerConversationId);
      return {
        ...bot,
        items: main.items,
        activeTurn: selectTurn(main.activeTurn),
        waits: main.waits,
        online,
        pages,
        loadingPage,
      };
    }),
  );
  const mainId = bot.bot?.ownerConversationId;
  const live = { ...bot, conversations: mainId ? { [mainId]: { items, activeTurn, waits } } : {} };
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

  const read = active ? query.data : undefined;
  const state = conversation.project({ live, online, pages, loadingPage }, read);

  // The conversation store owns what the page shows while the stream is connected. The query owns
  // the last read, for a page that opens before its stream answers and for when the computer is
  // away. So a read is copied in here, and what the stream changed is copied back in `onEvent`.
  useEffect(() => {
    // The store keeps what a read brought: a reply that ended while the stream was away is
    // announced once it is read.
    if (read) conversation.load(read.conversation.bot.ownerConversationId, read.main.items);
  }, [conversation, read]);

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
    const detail = { queryKey: detailKey, exact: true };
    void runBotStream(client.rpc, {
      botId,
      signal: controller.signal,
      onWorking: () => setStreamFailure(undefined),
      onEvent(event) {
        if (event.kind === "heartbeat") return;
        if (event.kind === "snapshot" && event.environmentId !== client.environmentId) return;
        const before = conversation.store.getState();
        conversation.apply(event);
        const after = conversation.store.getState();
        if (event.kind === "snapshot" && after.online) {
          // The snapshot holds no items. A read that began before it may miss an item committed in
          // between, so the Main conversation is read once more after any read that still runs.
          const running = queryClient.isFetching(detail) > 0;
          const reading = queryClient.refetchQueries(detail, { cancelRefetch: false });
          if (running) {
            void reading.then(() => queryClient.refetchQueries(detail, { cancelRefetch: false }));
          }
          // A Side or a Routine conversation that is open is read again for the same reason.
          void queryClient.invalidateQueries({
            queryKey: botQueryKeys.conversation(client.environmentKey, botId),
          });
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
          // The store owns the state here. The query gets a copy, for the next page and for offline.
          const response = asBotResponse(after.live);
          const cached = queryClient.getQueryData<BotConversationRead>(detailKey);
          if (response && cached?.source === "live") {
            const read: BotConversationRead = {
              source: "live",
              conversation: response,
              main: projectBotConversation(
                botConversationContent(after.live, response.bot.ownerConversationId),
                cached.main,
                true,
              ),
              conversationList: after.live.conversationList,
            };
            queryClient.setQueryData(detailKey, read);
          } else if (response && cached) {
            // The computer answers again: read from it what its saved snapshot showed.
            void queryClient.refetchQueries(detail, { cancelRefetch: false });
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
