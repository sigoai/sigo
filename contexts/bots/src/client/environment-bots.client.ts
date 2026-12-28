import { createKeyedStore, createStore, type KeyedStore, type StoreApi } from "@sigo/state";

import type { BotStreamEvent, BotSummary, ListBotsResponse } from "../contract.ts";
import type { BotsProblem } from "./bots-errors.ts";

export interface EnvironmentBotsState {
  readonly online: boolean;
  readonly catalog: ListBotsResponse | undefined;
}

export interface EnvironmentBotsStore {
  readonly store: KeyedStore<string, EnvironmentBotsState>;
  /** By Environment key: computers that answer while their Bots do not. */
  readonly problems: StoreApi<ReadonlyMap<string, BotsProblem>>;
  apply(environmentKey: string, environmentId: string, event: BotStreamEvent): void;
  disconnect(environmentKey: string): void;
  setProblem(environmentKey: string, problem: BotsProblem | undefined): void;
  patch(
    environmentKey: string,
    update: (bots: readonly BotSummary[]) => readonly BotSummary[],
  ): void;
}

export function createEnvironmentBotsStore(): EnvironmentBotsStore {
  const store = createKeyedStore<string, EnvironmentBotsState>();
  const problems = createStore<ReadonlyMap<string, BotsProblem>>(() => new Map());
  return {
    store,
    problems,
    apply(environmentKey, environmentId, event) {
      const current = store.get(environmentKey);
      if (event.kind === "snapshot") {
        if (event.environmentId !== environmentId) return;
        store.set(environmentKey, {
          online: true,
          catalog: {
            environmentId,
            revision: event.revision,
            bots: stabilizeBotSummaries(current?.catalog?.bots, event.bots),
            firstBot: event.firstBot,
          },
        });
        return;
      }
      if (!current?.catalog || event.revision < current.catalog.revision) return;
      const bots = projectCatalog(current.catalog.bots, event);
      const firstBot = event.kind === "bots_updated" ? event.firstBot : current.catalog.firstBot;
      if (bots !== current.catalog.bots) {
        store.set(environmentKey, {
          ...current,
          catalog: { environmentId, revision: event.revision, bots, firstBot },
        });
      }
    },
    disconnect(environmentKey) {
      const current = store.get(environmentKey);
      if (current?.online) store.set(environmentKey, { ...current, online: false });
    },
    setProblem(environmentKey, problem) {
      const known = problems.getState();
      if (known.get(environmentKey) === problem) return;
      const next = new Map(known);
      if (problem) next.set(environmentKey, problem);
      else next.delete(environmentKey);
      problems.setState(next, true);
    },
    patch(environmentKey, update) {
      const current = store.get(environmentKey);
      if (current?.catalog) {
        store.set(environmentKey, {
          ...current,
          catalog: { ...current.catalog, bots: update(current.catalog.bots) },
        });
      }
    },
  };
}

function projectCatalog(bots: readonly BotSummary[], event: BotStreamEvent) {
  if (event.kind === "bots_updated") return stabilizeBotSummaries(bots, event.bots);
  if (event.kind === "bot_deleted") return bots.filter((bot) => bot.id !== event.botId);
  if ("bot" in event) return upsertBotSummary(bots, event.bot);
  return bots;
}

export function upsertBotSummary(
  bots: readonly BotSummary[],
  next: BotSummary,
): readonly BotSummary[] {
  const current = bots.find((bot) => bot.id === next.id);
  if (!current) return [...bots, next];
  if (current.updatedAt > next.updatedAt || sameBot(current, next)) return bots;
  return bots.map((bot) => (bot === current ? next : bot));
}

function sameBot(left: BotSummary, right: BotSummary) {
  return left === right || JSON.stringify(left) === JSON.stringify(right);
}

function stabilizeBotSummaries(
  previous: readonly BotSummary[] | undefined,
  bots: readonly BotSummary[],
) {
  if (!previous) return bots;
  const byId = new Map(previous.map((bot) => [bot.id, bot]));
  return bots.map((bot) => {
    const before = byId.get(bot.id);
    return before && sameBot(before, bot) ? before : bot;
  });
}
