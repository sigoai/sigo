import { useQueries } from "@tanstack/react-query";

import { getBot } from "../client.ts";
import type { BotSummary } from "../contract.ts";
import { botQueryKeys, type BotEnvironmentTarget } from "./bot-query-options.ts";
import { cardAsks, taskAsks, type OwnerAsk } from "./owner-asks.ts";
import type { AccountBotQueries } from "./use-account-bots.ts";
import { localTasksQueryOptions } from "./use-local-task-cards.ts";

export interface AccountOwnerAsk extends OwnerAsk {
  readonly environmentId: string;
  readonly bot: BotSummary | undefined;
}

/**
 * Everything that the Bots of these computers ask now. A computer that does not answer is left out: nobody can
 * say whether its old questions still wait. `BotSummary.needsYouCount` only says where to look, because it also
 * counts what is asked in Lent terminals.
 */
export function useOwnerAsks(
  targets: readonly BotEnvironmentTarget[],
  { catalogs, localTasks }: Pick<AccountBotQueries, "catalogs" | "localTasks">,
): readonly AccountOwnerAsk[] {
  const live = targets.flatMap((target, index) => {
    const catalog = catalogs[index]?.data;
    return !target.avoidWake && catalog?.source === "live" ? [{ target, bots: catalog.bots }] : [];
  });
  const waiting = localTasks.filter(({ environmentId }) =>
    live.some(({ target }) => target.environmentId === environmentId),
  );
  const asking = live.flatMap(({ target, bots }) =>
    bots
      .filter(({ id, needsYouCount }) => needsYouCount > 0 || waiting.some((it) => it.botId === id))
      .map((bot) => ({ target, bot })),
  );
  const tasks = useQueries({
    queries: asking.map(({ target, bot }) => localTasksQueryOptions(target, bot.id)),
  });
  // The whole conversation comes with its cards, so it is read only for a Bot that asks something itself.
  const asksItself = asking.map(({ bot }, index) => {
    const read = tasks[index]?.data?.tasks;
    return read !== undefined && bot.needsYouCount > read.flatMap((it) => it.openDecisions).length;
  });
  const cards = useQueries({
    queries: asking.map(({ target, bot }, index) => ({
      queryKey: botQueryKeys.cards(target.environmentKey, bot.id),
      enabled: asksItself[index] ?? false,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const { decisionCards, activeTurn } = await getBot(target.rpc, bot.id, signal);
        return cardAsks(decisionCards, activeTurn !== null);
      },
    })),
  });
  return [
    ...waiting.flatMap((entry) => {
      const { environmentId, bot } = entry;
      const index = asking.findIndex(
        (it) => it.bot.id === entry.botId && it.target.environmentId === environmentId,
      );
      const task = tasks[index]?.data?.tasks.find(({ id }) => id === entry.taskId);
      return taskAsks(entry, task).map((ask) => Object.assign({}, ask, { environmentId, bot }));
    }),
    ...asking.flatMap(({ target: { environmentId }, bot }, index) =>
      asksItself[index]
        ? (cards[index]?.data ?? []).map((ask) => Object.assign({}, ask, { environmentId, bot }))
        : [],
    ),
  ];
}
