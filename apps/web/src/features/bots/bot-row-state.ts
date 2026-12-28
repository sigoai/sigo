import type { BotSummary } from "@sigo/bots/contract";
import type { OwnerAsk } from "@sigo/bots/headless";

import type { EnvironmentBotPresenceMeta } from "./bots-api.ts";

/** The second line of a Bot in the list, and what stands at its end (decision 0227). */
export interface BotRowState {
  /** What it asks or does now, or why it does nothing. */
  readonly line: string;
  readonly status?: "attention" | "active" | undefined;
  /** When that began. */
  readonly since?: number | undefined;
  /** It cannot work now, so its face and name are quiet. */
  readonly quiet: boolean;
}

export function botRowState({
  bot,
  presence,
  asks,
  work,
}: {
  readonly bot: Pick<BotSummary, "status" | "runtime">;
  readonly presence?:
    | Pick<
        EnvironmentBotPresenceMeta,
        "computerName" | "offline" | "queuedCount" | "quotaExhausted"
      >
    | undefined;
  /** What this Bot asks, in any order. */
  readonly asks: readonly Pick<OwnerAsk, "since" | "text">[];
  readonly work?: { readonly title: string; readonly since: number } | undefined;
}): BotRowState {
  const usedUp =
    bot.status === "quota_exhausted" ||
    Boolean(bot.runtime === "cloud" && presence?.quotaExhausted);
  const offline = bot.runtime === "local" && Boolean(presence?.offline) && !usedUp;
  const quiet = usedUp || offline || bot.status === "paused";
  const [first] = asks.toSorted((a, b) => a.since - b.since);
  if (first) return { line: first.text, status: "attention", since: first.since, quiet };
  if (usedUp) return { line: "Paused, cloud time used up today", quiet };
  if (offline) {
    const queued = presence?.queuedCount ? `, ${presence.queuedCount} queued` : "";
    return { line: `${presence?.computerName ?? "Computer"} is offline${queued}`, quiet };
  }
  if (work) return { line: work.title, status: "active", since: work.since, quiet };
  if (bot.status === "paused") return { line: "Paused by you", quiet };
  return { line: "Nothing to do", quiet };
}
