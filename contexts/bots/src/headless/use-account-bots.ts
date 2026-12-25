import { useKeyedStore } from "@sigo/state/react";
import {
  useQueries,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { runBotStream, type EnvironmentBotsStore } from "../client.ts";
import type { BotStreamEvent, BotSummary, BotTaskInboxEntry } from "../contract.ts";
import { environmentBotsFor, registerBotClientResource, setBotCatalog } from "./bot-cache.ts";
import {
  botCatalogQueryOptions,
  botInboxQueryOptions,
  botQueryKeys,
  BotCatalogLockedError,
  readBotCatalogSnapshot,
  type BotCatalogRead,
  type BotEnvironmentTarget,
} from "./bot-query-options.ts";

function applyCatalogEvent(
  queries: QueryClient,
  store: EnvironmentBotsStore,
  target: BotEnvironmentTarget,
  event: BotStreamEvent,
  signal: AbortSignal,
): void {
  if (event.kind === "heartbeat") return;
  const key = target.environmentKey;
  const previous = store.store.get(key)?.catalog;
  store.apply(key, target.environmentId, event);
  const next = store.store.get(key)?.catalog;
  if (next && next !== previous) {
    if (event.kind === "snapshot") {
      void queries.cancelQueries({ queryKey: [...botQueryKeys.list(key), "live"], exact: true });
    }
    setBotCatalog(queries, key, {
      ...next,
      source: "live",
      queuedCount: 0,
      quotaExhausted: false,
    });
  }
  if (
    event.kind === "snapshot" ||
    event.kind === "bots_updated" ||
    event.kind === "task_updated" ||
    event.kind === "turn_finished" ||
    event.kind === "decision_card_updated" ||
    event.kind === "bot_deleted"
  ) {
    if (!signal.aborted)
      void queries.invalidateQueries(
        { queryKey: botQueryKeys.inbox(key), exact: true },
        { cancelRefetch: false },
      );
  }
}

interface CatalogConnection {
  readonly controller: AbortController;
  readonly unregister: () => void;
  references: number;
}

const sharedConnections = new WeakMap<QueryClient, Map<string, CatalogConnection>>();

function acquireCatalog(
  client: QueryClient,
  store: EnvironmentBotsStore,
  target: BotEnvironmentTarget,
): () => void {
  let connections = sharedConnections.get(client);
  if (!connections) {
    connections = new Map();
    sharedConnections.set(client, connections);
  }
  const key = target.environmentKey;
  let entry = connections.get(key);
  if (!entry) {
    const controller = new AbortController();
    const currentConnections = connections;
    const unregister = registerBotClientResource(client, {
      environmentKey: key,
      cleanup() {
        controller.abort();
        currentConnections.delete(key);
      },
    });
    entry = { controller, unregister, references: 0 };
    connections.set(key, entry);
    void runBotStream(target.rpc, {
      signal: controller.signal,
      onEvent: (event) => applyCatalogEvent(client, store, target, event, controller.signal),
      onDisconnect() {
        const previous = store.store.get(key);
        if (!previous?.online) return;
        store.disconnect(key);
        void client.invalidateQueries({ queryKey: botQueryKeys.inbox(key), exact: true });
        if (!previous.catalog) return;
        const catalogKey = [...botQueryKeys.list(key), "live"];
        const cached = client.getQueryData(catalogKey);
        void readBotCatalogSnapshot(target, previous.catalog)
          .then((catalog) => {
            if (
              !controller.signal.aborted &&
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
  const connection = entry;
  const currentConnections = connections;
  connection.references++;
  return () => {
    if (--connection.references !== 0) return;
    connection.unregister();
    connection.controller.abort();
    if (currentConnections.get(key) !== connection) return;
    currentConnections.delete(key);
    store.store.delete(key);
  };
}

/**
 * What an empty list of Bots means. Only `ready` means that there are none; `locked` is solved by
 * opening the computer, and `failed` by a retry.
 */
export type BotListStatus = "loading" | "failed" | "locked" | "ready";

function botListStatus(catalogs: readonly UseQueryResult<BotCatalogRead>[]): BotListStatus {
  if (catalogs.some((catalog) => catalog.isPending)) return "loading";
  const failures = catalogs.filter((catalog) => catalog.isError);
  if (failures.length === 0) return "ready";
  return failures.every(({ error }) => error instanceof BotCatalogLockedError)
    ? "locked"
    : "failed";
}

export interface AccountBotQueries {
  readonly catalogs: readonly UseQueryResult<BotCatalogRead>[];
  readonly entries: readonly BotTaskInboxEntry[];
  readonly status: BotListStatus;
  /** Reads the catalogs that failed again. */
  readonly retry: () => void;
}

export function useAccountBotQueries(
  targets: readonly BotEnvironmentTarget[],
  active = true,
): AccountBotQueries {
  const queryClient = useQueryClient();
  const store = environmentBotsFor(queryClient);
  const streams = useRef(new Map<string, () => void>());
  useEffect(() => {
    const running = streams.current;
    const targetsByKey = new Map(
      active
        ? targets
            .filter((target) => !target.avoidWake)
            .map((target) => [target.environmentKey, target])
        : [],
    );
    for (const [key, release] of running) {
      if (targetsByKey.has(key)) continue;
      release();
      running.delete(key);
    }
    for (const [key, target] of targetsByKey) {
      if (!running.has(key)) running.set(key, acquireCatalog(queryClient, store, target));
    }
  }, [active, queryClient, store, targets]);

  useEffect(() => {
    const running = streams.current;
    return () => {
      for (const release of running.values()) release();
      running.clear();
    };
  }, [store]);

  const online = (key: string) => () => store.store.get(key)?.online ?? false;
  const catalogs = useQueries({
    queries: targets.map((target) => ({
      ...botCatalogQueryOptions(target, online(target.environmentKey)),
      enabled: active,
    })),
  });
  const inboxes = useQueries({
    queries: targets.map((target, index) => ({
      ...botInboxQueryOptions(target, online(target.environmentKey)),
      enabled: active && !target.avoidWake && catalogs[index]?.data?.source !== "snapshot",
    })),
  });
  const entries = inboxes.flatMap((query, index) => {
    if (targets[index]?.avoidWake || catalogs[index]?.data?.source === "snapshot") return [];
    return query.data?.entries ?? [];
  });
  const order = { attention: 0, active: 1, done: 2 };
  entries.sort(
    (a, b) =>
      order[a.inboxGroup] - order[b.inboxGroup] ||
      b.updatedAt - a.updatedAt ||
      b.taskNumber - a.taskNumber,
  );
  return {
    catalogs,
    entries,
    status: botListStatus(catalogs),
    retry: () => {
      for (const catalog of catalogs) if (catalog.isError) void catalog.refetch();
    },
  };
}

export function useEnvironmentBot<T>(
  environmentKey: string,
  botId: string,
  selector: (bot: import("../contract.ts").BotSummary | undefined) => T,
): T | undefined {
  const environments = environmentBotsFor(useQueryClient());
  return useKeyedStore(environments.store, environmentKey, (state) =>
    selector(state.catalog?.bots.find((bot) => bot.id === botId)),
  );
}

/** What the last read list of Bots says about one Bot: enough for its name and picture before its conversation is there. */
export function useListedBot(environmentKey: string, botId: string): BotSummary | undefined {
  const lists = useQueryClient().getQueriesData<BotCatalogRead>({
    queryKey: botQueryKeys.list(environmentKey),
  });
  for (const [, list] of lists) {
    const bot = list?.bots.find(({ id }) => id === botId);
    if (bot) return bot;
  }
  return undefined;
}
