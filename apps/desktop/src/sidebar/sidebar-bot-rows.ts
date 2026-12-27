import type { SidebarBotItemSliceVm, SidebarBotsSliceVm } from "sigo-native";

import { isListed } from "./sidebar-filter.ts";
import { PLAIN_ROW, type SidebarRow } from "./sidebar-row.ts";

/** Its computer cannot be reached, or it does not run now. */
export function isBotQuiet(bot: SidebarBotItemSliceVm): boolean {
  return bot.offlineComputerName !== null || bot.quotaExhausted || bot.paused;
}

/**
 * The Bots group: every Bot in use on the computers that are listed. What a Bot works on is in the list of agents, so its row has
 * no mark.
 */
export function buildBotRows(
  bots: SidebarBotsSliceVm,
  filter: Parameters<typeof isListed>[0],
): readonly SidebarRow[] {
  const listed = [...bots.activeBots, ...bots.pausedBots.filter((bot) => bot.quotaExhausted)];
  return listed.filter((bot) => isListed(filter, bot.environmentId)).map(botRow);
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
    extra: offline ? "Offline" : off ? "Paused" : "",
  };
}
