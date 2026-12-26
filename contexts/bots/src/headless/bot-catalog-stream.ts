import type { QueryClient } from "@tanstack/react-query";

import {
  applyBotInboxChange,
  botsProblem,
  runBotStream,
  type BotEventHandler,
  type BotInboxChange,
  type EnvironmentBotsStore,
} from "../client.ts";
import type { BotInboxResponse, BotStreamEvent } from "../contract.ts";
import { environmentBotsFor, registerBotClientResource, setBotCatalog } from "./bot-cache.ts";
import {
  botQueryKeys,
  readBotCatalogSnapshot,
  type BotEnvironmentTarget,
} from "./bot-query-options.ts";

/** Events that can change the Bot Inbox of a Host daemon that does not stream it. */
const INBOX_EVENTS: ReadonlySet<BotStreamEvent["kind"]> = new Set([
  "snapshot",
  "bots_updated",
  "task_updated",
  "turn_finished",
  "decision_card_updated",
  "bot_deleted",
]);

/** The first failure can be a passing one, so it is not shown before the next try fails too. */
const FAILURES_SHOWN = 2;

function applyCatalogEvent(
  queries: QueryClient,
  store: EnvironmentBotsStore,
  target: BotEnvironmentTarget,
  event: BotStreamEvent,
): void {
  const key = target.environmentKey;
  const previous = store.store.get(key)?.catalog;
  store.apply(key, target.environmentId, event);
  const next = store.store.get(key)?.catalog;
  if (!next || next === previous) return;
  if (event.kind === "snapshot")
    void queries.cancelQueries({ queryKey: [...botQueryKeys.list(key), "live"], exact: true });
  setBotCatalog(queries, key, { ...next, source: "live", queuedCount: 0, quotaExhausted: false });
}

function applyInboxChange(
  queries: QueryClient,
  { environmentKey, environmentId }: BotEnvironmentTarget,
  revision: number,
  change: BotInboxChange,
): void {
  const queryKey = botQueryKeys.inbox(environmentKey);
  // A read that is still under way is older than this change.
  void queries.cancelQueries({ queryKey, exact: true });
  queries.setQueryData<BotInboxResponse>(queryKey, (current) => ({
    environmentId,
    revision,
    entries: [...applyBotInboxChange(current?.entries ?? [], change)],
    localTasks: change.localTasks ?? current?.localTasks ?? [],
  }));
}

function followCatalog(
  client: QueryClient,
  store: EnvironmentBotsStore,
  target: BotEnvironmentTarget,
  signal: AbortSignal,
): void {
  const key = target.environmentKey;
  const invalidateInbox = (cancelRefetch: boolean) =>
    void client.invalidateQueries(
      { queryKey: botQueryKeys.inbox(key), exact: true },
      { cancelRefetch },
    );
  let failures = 0;
  let streamsInbox = false;
  const onEvent: BotEventHandler = (event, inbox) => {
    if (event.kind === "heartbeat") return;
    applyCatalogEvent(client, store, target, event);
    if (event.kind === "snapshot" || event.kind === "bots_updated") {
      // Any of them can have changed, and an answer on another device is one of the reasons.
      void client.invalidateQueries({ queryKey: botQueryKeys.localTasks(key) });
    }
    if (event.kind === "snapshot") streamsInbox = inbox !== undefined;
    if (inbox) applyInboxChange(client, target, event.revision, inbox);
    else if (!streamsInbox && INBOX_EVENTS.has(event.kind)) invalidateInbox(false);
  };
  void runBotStream(target.rpc, {
    includeInbox: true,
    signal,
    onEvent,
    onWorking() {
      failures = 0;
      store.setProblem(key, undefined);
    },
    onFailure(error) {
      const problem = botsProblem(error);
      failures = problem ? failures + 1 : 0;
      if (problem !== "failing" || failures >= FAILURES_SHOWN) store.setProblem(key, problem);
    },
    onDisconnect() {
      const previous = store.store.get(key);
      if (!previous?.online) return;
      store.disconnect(key);
      invalidateInbox(true);
      if (!previous.catalog) return;
      const catalogKey = [...botQueryKeys.list(key), "live"];
      const cached = client.getQueryData(catalogKey);
      void readBotCatalogSnapshot(target, previous.catalog)
        .then((catalog) => {
          if (
            !signal.aborted &&
            !store.store.get(key)?.online &&
            client.getQueryData(catalogKey) === cached
          ) {
            setBotCatalog(client, key, catalog);
            void client.invalidateQueries({
              queryKey: catalogKey,
              exact: true,
              refetchType: "none",
            });
          }
        })
        .catch(() => undefined);
    },
  });
}

interface CatalogConnection {
  /** Ends the subscription, or its pause between two tries, and starts a new one. */
  readonly restart: () => void;
  readonly close: () => void;
  references: number;
}

const sharedConnections = new WeakMap<QueryClient, Map<string, CatalogConnection>>();

function openConnection(
  client: QueryClient,
  store: EnvironmentBotsStore,
  target: BotEnvironmentTarget,
  onClose: () => void,
): CatalogConnection {
  let controller = new AbortController();
  const close = () => {
    controller.abort();
    unregister();
    onClose();
  };
  const unregister = registerBotClientResource(client, {
    environmentKey: target.environmentKey,
    cleanup: close,
  });
  followCatalog(client, store, target, controller.signal);
  return {
    references: 0,
    close,
    restart() {
      controller.abort();
      controller = new AbortController();
      followCatalog(client, store, target, controller.signal);
    },
  };
}

/** Follows the Bots and the Bot Inbox of one computer until every caller released it. */
export function acquireBotCatalog(client: QueryClient, target: BotEnvironmentTarget): () => void {
  const store = environmentBotsFor(client);
  const connections = sharedConnections.get(client) ?? new Map<string, CatalogConnection>();
  sharedConnections.set(client, connections);
  const key = target.environmentKey;
  const connection =
    connections.get(key) ??
    openConnection(client, store, target, () => {
      if (connections.get(key) === connection) connections.delete(key);
    });
  connections.set(key, connection);
  connection.references++;
  return () => {
    if (--connection.references !== 0) return;
    const current = connections.get(key) === connection;
    connection.close();
    if (!current) return;
    store.store.delete(key);
    store.setProblem(key, undefined);
  };
}

/** Asks for the Bots of a computer now instead of after the pause between two tries. */
export function retryBotCatalog(client: QueryClient, environmentKey: string): void {
  sharedConnections.get(client)?.get(environmentKey)?.restart();
}
