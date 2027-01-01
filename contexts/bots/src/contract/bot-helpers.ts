import { type BotActivityEntry, type BotSummary } from "./bot-summary-schemas.ts";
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

/**
 * Whether its mark moves (Decision 0269): it answers in a conversation, or something it gave out is worked on. A Bot
 * that needs its owner, that rests or whose computer is away stands still.
 */
export function isBotWorking(
  bot: Pick<BotSummary, "inProgressCount" | "needsYouCount" | "runtime" | "status">,
  { online, quotaExhausted }: { readonly online: boolean; readonly quotaExhausted: boolean },
): boolean {
  if (bot.inProgressCount === 0 || bot.needsYouCount > 0) return false;
  return bot.status === "active" && !quotaExhausted && (online || bot.runtime === "cloud");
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

type DocumentText = Pick<BotDocument, "kind" | "content">;

function textOf(documents: readonly DocumentText[], kind: BotDocument["kind"]): string {
  return documents.find((document) => document.kind === kind)?.content ?? "";
}

const HEADING = /^\s*#/;

function saysSomething(line: string): boolean {
  return /[\p{L}\p{N}]/u.test(line) && !HEADING.test(line);
}

/** How many things are written down in Rules: its lines without the empty ones and the headings. */
export function countRules(documents: readonly DocumentText[]): number {
  return textOf(documents, "soul").split("\n").filter(saysSomething).length;
}

/**
 * What the Bot is for: the first line of its Rules (decision 0255), without the mark of a list. Every new Bot gets
 * `Default Guardrails`, which says nothing about this one, so Rules that begin with them say nothing yet.
 */
export function botPurpose(documents: readonly DocumentText[]): string | undefined {
  for (const line of textOf(documents, "soul").split("\n")) {
    if (/^\s*#+\s*Default Guardrails\s*$/.test(line)) return undefined;
    if (saysSomething(line)) return line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim();
  }
  return undefined;
}

export type MemoryReceipt = Extract<BotActivityEntry, { kind: "memory_receipt" }>;

const TOLD: ReadonlySet<BotActivityEntry["kind"]> = new Set([
  "delegated_answer",
  "migration_receipt",
  "skill_receipt",
]);

/**
 * What finished work leaves in the conversation. What it read or ran is not told; what it changed or answered for its
 * owner is (decision 0225), and what it remembered has a line of its own (decision 0255).
 */
export function toldActivity(entries: readonly BotActivityEntry[]): {
  readonly steps: readonly BotActivityEntry[];
  readonly remembered: readonly MemoryReceipt[];
} {
  return {
    steps: entries.some(({ kind }) => TOLD.has(kind))
      ? entries.filter(({ kind }) => kind !== "memory_receipt")
      : [],
    remembered: entries.filter((entry) => entry.kind === "memory_receipt"),
  };
}

/** The words of a line that the Bot wrote into Memory, without the mark of the list. */
export function rememberedWords({ addedLine }: Pick<MemoryReceipt, "addedLine">): string {
  return addedLine.replace(/^- /, "");
}

/** Memory without this line, or `undefined` when it is not there as the Bot wrote it. */
export function memoryWithout(
  documents: readonly DocumentText[],
  { addedLine }: Pick<MemoryReceipt, "addedLine">,
): string | undefined {
  const lines = textOf(documents, "memory").split("\n");
  const at = lines.map((line) => line.trimEnd()).lastIndexOf(addedLine);
  return at === -1 ? undefined : lines.filter((_, index) => index !== at).join("\n");
}
