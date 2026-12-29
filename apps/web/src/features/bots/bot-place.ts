import type { BotSummary } from "@sigo/bots/contract";
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import { remainingQuotaPercent } from "@sigo/cloud-environments/headless";

import type { BotBlock } from "./bot-chat-top.tsx";

/** Where the Bot works and what keeps it from working, after its name in the title row. */
export function botPlace({
  bot,
  computerName,
  usage,
  quotaExhausted,
  offline,
}: {
  readonly bot: Pick<BotSummary, "runtime" | "status">;
  readonly computerName: string;
  readonly usage: CloudUsageSummary | undefined;
  readonly quotaExhausted: boolean;
  readonly offline: boolean;
}): string {
  if (quotaExhausted) return "Cloud computer · paused";
  if (offline) return `${computerName} · offline`;
  // Said also while the computer sleeps: it is what the next message will use up.
  if (bot.runtime === "cloud" && bot.status !== "paused" && usage?.warning80)
    return `Cloud computer · ${remainingQuotaPercent(usage)}% left today`;
  const place = bot.runtime === "local" ? computerName : "Cloud computer";
  return bot.status === "paused" ? `${place} · paused` : place;
}

/** "36 min left today"; hours once there is more than one. */
export function cloudTimeLeft({ remainingSeconds }: CloudUsageSummary): string {
  const minutes = Math.max(0, Math.floor(remainingSeconds / 60));
  if (minutes < 120) return `${minutes} min left today`;
  return `${Math.floor(minutes / 60)} hours left today`;
}

/** What keeps a Bot from working now, and what its title row says about where it works. */
export function botStanding({
  bot,
  computerName,
  usage,
  cloud,
  away,
}: {
  readonly bot: Pick<BotSummary, "runtime" | "status">;
  readonly computerName: string;
  readonly usage: CloudUsageSummary | undefined;
  /** The account knows its computer as a Cloud computer. */
  readonly cloud: boolean;
  /** The page shows what this device kept, not what the computer says now. */
  readonly away: boolean;
}): {
  readonly isQuotaExhausted: boolean;
  readonly isLocalOffline: boolean;
  readonly place: string;
  readonly block: BotBlock | undefined;
} {
  const isQuotaExhausted =
    bot.status === "quota_exhausted" ||
    Boolean((bot.runtime === "cloud" || cloud) && usage?.exhausted);
  const isLocalOffline = !isQuotaExhausted && bot.runtime === "local" && away;
  let block: BotBlock | undefined;
  if (isQuotaExhausted) block = "quota";
  else if (isLocalOffline) block = "offline";
  else if (bot.status === "paused") block = "paused";
  return {
    isQuotaExhausted,
    isLocalOffline,
    place: botPlace({
      bot,
      computerName,
      usage,
      quotaExhausted: isQuotaExhausted,
      offline: isLocalOffline,
    }),
    block,
  };
}
