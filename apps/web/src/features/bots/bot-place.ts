import { isBotWorking, type BotSummary } from "@sigo/bots/contract";
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";

import type { BotBlock } from "./bot-chat-top.tsx";

/** The composer and the title use the same reason. A paused Bot on an offline computer cannot be resumed. */
export function botBlock({
  bot,
  quotaExhausted,
  offline,
}: {
  readonly bot: Pick<BotSummary, "status">;
  readonly quotaExhausted: boolean;
  readonly offline: boolean;
}): BotBlock | undefined {
  if (quotaExhausted) return "quota";
  if (offline) return "offline";
  return bot.status === "paused" ? "paused" : undefined;
}

/** "36 min left today"; hours once there is more than one. */
export function cloudTimeLeft({ remainingSeconds }: CloudUsageSummary): string {
  const minutes = Math.max(0, Math.floor(remainingSeconds / 60));
  if (minutes < 120) return `${minutes} min left today`;
  return `${Math.floor(minutes / 60)} hours left today`;
}

/** Whether a Bot works now, and what keeps it from working. */
export function botStanding({
  bot,
  usage,
  cloud,
  away,
}: {
  readonly bot: Pick<BotSummary, "inProgressCount" | "needsYouCount" | "runtime" | "status">;
  readonly usage: CloudUsageSummary | undefined;
  /** The account knows its computer as a Cloud computer. */
  readonly cloud: boolean;
  /** The page shows what this device kept, not what the computer says now. */
  readonly away: boolean;
}): {
  readonly isQuotaExhausted: boolean;
  readonly isLocalOffline: boolean;
  readonly isWorking: boolean;
  readonly block: BotBlock | undefined;
} {
  const isQuotaExhausted =
    bot.status === "quota_exhausted" ||
    Boolean((bot.runtime === "cloud" || cloud) && usage?.exhausted);
  const isLocalOffline = !isQuotaExhausted && bot.runtime === "local" && away;
  return {
    isQuotaExhausted,
    isLocalOffline,
    isWorking: isBotWorking(bot, { online: !away, quotaExhausted: isQuotaExhausted }),
    block: botBlock({ bot, quotaExhausted: isQuotaExhausted, offline: isLocalOffline }),
  };
}
