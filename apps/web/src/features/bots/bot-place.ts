import type { BotSummary } from "@sigo/bots/contract";
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import { remainingQuotaPercent } from "@sigo/cloud-environments/headless";

/** Where the Bot works and what keeps it from working, after its name in the title row. */
export function botPlace({
  bot,
  computerName,
  usage,
  quotaExhausted,
  offline,
  hibernated,
}: {
  readonly bot: Pick<BotSummary, "runtime" | "status">;
  readonly computerName: string;
  readonly usage: CloudUsageSummary | undefined;
  readonly quotaExhausted: boolean;
  readonly offline: boolean;
  readonly hibernated: boolean;
}): string {
  if (quotaExhausted) return "Cloud computer · paused";
  if (offline) return `${computerName} · offline`;
  // Said also while the computer sleeps: it is what the next message will use up.
  if (bot.runtime === "cloud" && bot.status !== "paused" && usage?.warning80)
    return `Cloud computer · ${remainingQuotaPercent(usage)}% left today`;
  if (hibernated) return "Cloud computer · hibernated";
  if (bot.status === "paused") return "Paused";
  return bot.runtime === "local" ? "Local" : "Cloud computer";
}

/** "36 minutes left today"; hours once there is more than one. */
export function cloudTimeLeft({ remainingSeconds }: CloudUsageSummary): string {
  const minutes = Math.max(0, Math.floor(remainingSeconds / 60));
  if (minutes < 120) return `${minutes} ${minutes === 1 ? "minute" : "minutes"} left today`;
  return `${Math.floor(minutes / 60)} hours left today`;
}
