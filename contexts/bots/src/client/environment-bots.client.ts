import { createKeyedStore, type KeyedStore } from "@sigo/state";

import type { BotStreamEvent, BotSummary, ListBotsResponse } from "../contract.ts";

export interface EnvironmentBotsState {
  readonly online: boolean;
  readonly catalog: ListBotsResponse | undefined;
}

export interface EnvironmentBotsStore {
  readonly store: KeyedStore<string, EnvironmentBotsState>;
  apply(environmentKey: string, environmentId: string, event: BotStreamEvent): void;
  disconnect(environmentKey: string): void;
  resume(environmentKey: string): void;
  patch(
    environmentKey: string,
    update: (bots: readonly BotSummary[]) => readonly BotSummary[],
  ): void;
}

export function createEnvironmentBotsStore(): EnvironmentBotsStore {
  const store = createKeyedStore<string, EnvironmentBotsState>();
  return {
    store,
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
          },
        });
        return;
      }
      if (!current?.catalog || event.revision < current.catalog.revision) return;
      const bots = projectCatalog(current.catalog.bots, event);
      if (bots !== current.catalog.bots) {
        store.set(environmentKey, {
          ...current,
          catalog: { environmentId, revision: event.revision, bots },
        });
      }
    },
    resume(environmentKey) {
      const current = store.get(environmentKey);
      if (current?.catalog && !current.online)
        store.set(environmentKey, { ...current, online: true });
    },
    disconnect(environmentKey) {
      const current = store.get(environmentKey);
      if (current?.online) store.set(environmentKey, { ...current, online: false });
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
