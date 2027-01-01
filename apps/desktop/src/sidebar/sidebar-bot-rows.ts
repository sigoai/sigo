import type { SidebarBotItemSliceVm, SidebarBotsSliceVm } from "sigo-native";

import { isListed } from "./sidebar-filter.ts";
import { PLAIN_ROW, type SidebarRow } from "./sidebar-row.ts";

/** Its computer cannot be reached, or it does not run now. */
export function isBotQuiet(bot: SidebarBotItemSliceVm): boolean {
  return bot.offlineComputerName !== null || bot.quotaExhausted || bot.paused;
}

/**
 * The Bots group: every Bot in use on the computers that are listed. A row ends with the same mark as an agent, and with
 * none at rest (decision 0265).
 */
export function buildBotRows(
  bots: SidebarBotsSliceVm,
  filter: Parameters<typeof isListed>[0],
): readonly SidebarRow[] {
  const listed = [...bots.activeBots, ...bots.pausedBots.filter((bot) => bot.quotaExhausted)];
  return listed.filter((bot) => isListed(filter, bot.environmentId)).map(botRow);
}

function botState(bot: SidebarBotItemSliceVm): SidebarRow["state"] {
  if (isBotQuiet(bot)) return null;
  if (bot.needsYouCount > 0) return "needs";
  if (bot.inProgressCount > 0) return "working";
  return bot.unread ? "done" : null;
}

function botRow(bot: SidebarBotItemSliceVm): SidebarRow {
  const offline = bot.offlineComputerName !== null;
  const off = isBotQuiet(bot);
  return {
    ...PLAIN_ROW,
    key: `bot:${bot.botId}`,
    target: { kind: "bot", bot },
    name: bot.name,
    bot: { seed: bot.avatarSeed, tone: off ? null : bot.avatarTone },
    unread: bot.unread && !off,
    off,
    state: botState(bot),
    extra: offline ? "Offline" : off ? "Paused" : "",
  };
}
