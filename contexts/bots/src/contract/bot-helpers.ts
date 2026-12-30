import { type BotSummary } from "./bot-summary-schemas.ts";
import {
  type ActiveBotTurn,
  type BotConversationItem,
  type BotDocument,
} from "./conversation-schemas.ts";

// ---- Pure Domain Helpers ----

/** Whether a Bot has messages newer than the synced multi-device `readSeq`. */
export function isBotUnread(bot: Pick<BotSummary, "lastMessageSeq" | "readSeq">): boolean {
  return bot.lastMessageSeq > bot.readSeq;
}

/** Format elapsed turn work duration into the collapsed activity pill copy (e.g., `"Worked for 4s"`, `"Worked for 6m"`). */
export function formatWorkedDuration(durationMs: number): string {
  const safeMs = Math.max(0, Math.round(durationMs));
  const seconds = Math.max(1, Math.round(safeMs / 1000));
  if (seconds < 60) return `Worked for ${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `Worked for ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `Worked for ${hours}h ${remMinutes}m` : `Worked for ${hours}h`;
}

/**
 * Partition sidebar Bots per Decision 0051:
 * Manually paused Bots with nothing pending (`needsYouCount === 0 && inProgressCount === 0`)
 * fold into `"Paused N"`, unless that Bot is currently open (`openBotId`).
 */
export function partitionSidebarBots(
  bots: readonly BotSummary[],
  openBotId?: string,
): { readonly visible: readonly BotSummary[]; readonly pausedFolded: readonly BotSummary[] } {
  const visible: BotSummary[] = [];
  const pausedFolded: BotSummary[] = [];
  for (const bot of bots) {
    const canFold =
      bot.status === "paused" &&
      bot.needsYouCount === 0 &&
      bot.inProgressCount === 0 &&
      bot.id !== openBotId;
    if (canFold) {
      pausedFolded.push(bot);
    } else {
      visible.push(bot);
    }
  }
  return { visible, pausedFolded };
}

/** Extract a single-line tooltip preview (last sentence or compact excerpt) from message text. */
export function truncatePreview(text: string, maxLength = 160): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength - 1).trimEnd()}…`;
}

/** Compact relative timestamp for sidebar Bot rows (e.g., `"just now"`, `"2m"`, `"1h"`, `"3d"`). */
export function formatBotRelativeTime(timestampMs: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h`;
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays}d`;
}

/**
 * Whether a Bot conversation is still in its freshly created first-message state (DeskBotNew board):
 * created notice present, no earlier archived pages, no active turn, at most the opening greeting,
 * and no user message, decision card, or activity summary yet.
 */
export function isBotFirstMessageState(options: {
  readonly items: readonly BotConversationItem[];
  readonly responsibility?: string | undefined;
  readonly activeTurn?: ActiveBotTurn | null | undefined;
  readonly hasEarlierMessages?: boolean | undefined;
}): boolean {
  if (options.responsibility || options.hasEarlierMessages) return false;
  if (options.activeTurn != null) return false;
  let hasCreatedNotice = false;
  let assistantMessages = 0;
  for (const item of options.items) {
    if (item.kind === "system_notice") {
      if (item.code === "created") hasCreatedNotice = true;
      continue;
    }
    if (item.kind === "assistant_message") {
      assistantMessages += 1;
      if (assistantMessages > 1) return false;
      continue;
    }
    if (item.kind === "decision_card") {
      // Onboarding setting cards (such as Connect services for preset bots) may appear before the user's first message.
      continue;
    }
    return false;
  }
  return hasCreatedNotice;
}

/** How many things are written down in Rules: its lines without the empty ones and the headings. */
export function countRules(documents: readonly Pick<BotDocument, "kind" | "content">[]): number {
  const text = documents.find(({ kind }) => kind === "soul")?.content ?? "";
  return text.split("\n").filter((line) => /[\p{L}\p{N}]/u.test(line) && !/^\s*#/.test(line))
    .length;
}
