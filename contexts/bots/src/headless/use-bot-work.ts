import { useQueries } from "@tanstack/react-query";

import type { LocalTask } from "../contract.ts";
import type { BotEnvironmentTarget } from "./bot-query-options.ts";
import type { AccountBotQueries } from "./use-account-bots.ts";
import { localTasksQueryOptions } from "./use-local-task-cards.ts";

/** What a Bot works on now. */
export interface BotWork {
  readonly environmentId: string;
  readonly botId: string;
  readonly title: string;
  readonly since: number;
}

/** The Task of these whose work began last, or undefined while none is under way. */
export function workOf(tasks: readonly LocalTask[]): Pick<BotWork, "title" | "since"> | undefined {
  return tasks
    .flatMap(({ title, attempts }) =>
      attempts
        .filter(({ endedAt }) => endedAt === undefined)
        .map(({ startedAt, createdAt }) => ({ title, since: startedAt ?? createdAt })),
    )
    .toSorted((a, b) => b.since - a.since)[0];
}

/**
 * What the Bots of these computers work on. The Tasks are read only for a Bot whose summary says that work is under
 * way, and every change to them is followed by the list of Bots.
 */
export function useBotWork(
  targets: readonly BotEnvironmentTarget[],
  { catalogs }: Pick<AccountBotQueries, "catalogs">,
): readonly BotWork[] {
  const working = targets.flatMap((target, index) => {
    const catalog = catalogs[index]?.data;
    if (target.avoidWake || catalog?.source !== "live") return [];
    return catalog.bots
      .filter(({ inProgressCount }) => inProgressCount > 0)
      .map(({ id }) => ({ target, botId: id }));
  });
  const tasks = useQueries({
    queries: working.map(({ target, botId }) => localTasksQueryOptions(target, botId)),
  });
  return working.flatMap(({ target: { environmentId }, botId }, index) => {
    const work = workOf(tasks[index]?.data?.tasks ?? []);
    return work ? [{ environmentId, botId, ...work }] : [];
  });
}
