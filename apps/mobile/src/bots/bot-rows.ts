// What a row of the Bots list says (IOSBotsList board, decision 0234), and how many Bots wait for their owner.
import { isBotWorking, type BotSummary } from "@sigo/bots/contract";

import { compactElapsed } from "../account/pane-geometry.ts";

export interface AccountBotEntry {
  readonly environmentId: string;
  readonly environmentName: string;
  readonly online: boolean;
  readonly queuedEvents?: number | undefined;
  readonly quotaExhausted?: boolean | undefined;
  readonly bot: BotSummary;
}

export interface BotRow {
  readonly key: string;
  readonly entry: AccountBotEntry;
  /** It cannot work now: its computer is away, its cloud time is used up, or somebody paused it. */
  readonly off: boolean;
  readonly needs: boolean;
  readonly runs: boolean;
  /** Its owner deleted it, and its computer has not answered yet. */
  readonly deleting: boolean;
  /** What it asks or does, in one line. */
  readonly line: string;
  /** Empty while it works, when it is off, and in its first minute. */
  readonly time: string;
}

export function botRowKey(environmentId: string, botId: string): string {
  return `${environmentId}:${botId}`;
}

function botRow(entry: AccountBotEntry, now: number): BotRow {
  const { bot, environmentName, queuedEvents = 0 } = entry;
  const away = bot.runtime === "local" && !entry.online;
  const spent = entry.quotaExhausted === true;
  const needs = !away && !spent && bot.needsYouCount > 0;
  const paused = bot.status === "paused" && !needs;
  const off = away || spent || paused;
  const runs = isBotWorking(bot, { online: entry.online, quotaExhausted: spent });
  const said = bot.lastMessagePreview.trim();
  let line = said || bot.responsibility.trim() || "Nothing to do";
  if (spent) line = "Paused until tomorrow";
  else if (away) {
    const waits = queuedEvents === 1 ? "1 event waits" : `${queuedEvents} events wait`;
    line = `${environmentName} is offline${queuedEvents > 0 ? ` \u00b7 ${waits}` : ""}`;
  } else if (paused) line = "Paused";
  return {
    key: botRowKey(entry.environmentId, bot.id),
    entry,
    off,
    needs,
    runs,
    deleting: false,
    line,
    time: off || runs || said === "" ? "" : compactElapsed(bot.lastActivityAt, now),
  };
}

/** In the order in which the Bots were made, so each one stays where it was. */
export function botRows(
  entries: readonly AccountBotEntry[],
  now: number,
  deleting?: ReadonlySet<string>,
): readonly BotRow[] {
  return entries
    .map((entry) => {
      const row = botRow(entry, now);
      if (!deleting?.has(row.key)) return row;
      const line = "Deleting\u2026";
      return { ...row, deleting: true, off: true, needs: false, runs: false, line, time: "" };
    })
    .toSorted((a, b) => a.entry.bot.createdAt - b.entry.bot.createdAt || (a.key < b.key ? -1 : 1));
}

/** The red number of the tab: how many Bots wait for their owner, not how many questions they have. */
export function botsThatWait(entries: readonly AccountBotEntry[]): number {
  return entries.filter((entry) => botRow(entry, 0).needs).length;
}

/** The Bots without cloud time, as the subject of `goes on tomorrow`. */
export function spentBots(entries: readonly AccountBotEntry[]) {
  const [first, ...others] = entries.filter(({ quotaExhausted }) => quotaExhausted === true);
  if (!first) return undefined;
  return others.length === 0
    ? { text: `${first.bot.name} goes on tomorrow.`, more: "With more cloud time it goes on now." }
    : {
        text: `${others.length + 1} Bots go on tomorrow.`,
        more: "With more cloud time they go on now.",
      };
}
