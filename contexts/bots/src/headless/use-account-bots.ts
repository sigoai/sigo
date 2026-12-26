import { useKeyedStore, useStore } from "@sigo/state/react";
import { useQueries, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import type { BotsProblem } from "../client.ts";
import type { BotSummary, BotTaskInboxEntry, LocalTaskInboxEntry } from "../contract.ts";
import { environmentBotsFor } from "./bot-cache.ts";
import { acquireBotCatalog, retryBotCatalog } from "./bot-catalog-stream.ts";
import {
  botCatalogQueryOptions,
  botInboxQueryOptions,
  botQueryKeys,
  BotCatalogLockedError,
  type BotCatalogRead,
  type BotEnvironmentTarget,
} from "./bot-query-options.ts";

/**
 * What an empty list of Bots means. Only `ready` means that there are none; `locked` is solved by
 * opening the computer, and `failed` by a retry.
 */
export type BotListStatus = "loading" | "failed" | "locked" | "ready";

/** The status of an empty list that these catalogs make. */
export function botListStatus(catalogs: readonly UseQueryResult<BotCatalogRead>[]): BotListStatus {
  if (catalogs.some((catalog) => catalog.isPending)) return "loading";
  const failures = catalogs.filter((catalog) => catalog.isError);
  if (failures.length === 0) return "ready";
  return failures.every(({ error }) => error instanceof BotCatalogLockedError)
    ? "locked"
    : "failed";
}

export interface AccountLocalTask extends LocalTaskInboxEntry {
  readonly environmentId: string;
  readonly bot: BotSummary;
}

export interface AccountBotQueries {
  readonly catalogs: readonly UseQueryResult<BotCatalogRead>[];
  readonly entries: readonly BotTaskInboxEntry[];
  /** Local Tasks that wait for their owner, the longest wait first. */
  readonly localTasks: readonly AccountLocalTask[];
  /** By target: why its computer answers but its Bots do not. */
  readonly problems: readonly (BotsProblem | undefined)[];
  readonly status: BotListStatus;
  /** Reads the catalogs that failed again. */
  readonly retry: () => void;
  /** Asks one computer for its Bots now instead of after the pause between two tries. */
  readonly retryComputer: (environmentKey: string) => void;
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
      if (!running.has(key)) running.set(key, acquireBotCatalog(queryClient, target));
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
  // These stay while their computer cannot be reached: the card says so.
  const localTasks = inboxes
    .flatMap((query, index) => {
      const environmentId = targets[index]?.environmentId;
      const bots = new Map(catalogs[index]?.data?.bots.map((bot) => [bot.id, bot]));
      if (!environmentId) return [];
      return (query.data?.localTasks ?? []).flatMap((task) => {
        const bot = bots.get(task.botId);
        return bot ? [{ ...task, environmentId, bot }] : [];
      });
    })
    .toSorted((a, b) => a.since - b.since);
  const order = { attention: 0, active: 1, done: 2 };
  entries.sort(
    (a, b) =>
      order[a.inboxGroup] - order[b.inboxGroup] ||
      b.updatedAt - a.updatedAt ||
      b.taskNumber - a.taskNumber,
  );
  const failing = useStore(store.problems, (state) => state);
  const problems = targets.map((target) =>
    target.avoidWake ? undefined : failing.get(target.environmentKey),
  );
  return {
    catalogs,
    entries,
    localTasks,
    problems,
    status: botListStatus(catalogs),
    retry: () => {
      for (const catalog of catalogs) if (catalog.isError) void catalog.refetch();
    },
    retryComputer: (key) => retryBotCatalog(queryClient, key),
  };
}

export function useEnvironmentBot<T>(
  environmentKey: string,
  botId: string,
  selector: (bot: BotSummary | undefined) => T,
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
