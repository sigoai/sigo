import type { SidebarBotItemSliceVm, SidebarBotsSliceVm } from "sigo-native";

import { PLAIN_ROW, type SidebarCurrent, type SidebarRow } from "./sidebar-row.ts";

/** Its computer cannot be reached, or it does not run now. */
export function isBotQuiet(bot: SidebarBotItemSliceVm): boolean {
  return bot.offlineComputerName !== null || bot.quotaExhausted || bot.paused;
}

/**
 * The Bots group: every Bot in use, or one row that says how to get the first. What a Bot works
 * on is in the list of agents, so its row has no mark.
 */
export function buildBotRows(
  bots: SidebarBotsSliceVm,
  current: SidebarCurrent,
): readonly SidebarRow[] {
  const listed = [...bots.activeBots, ...bots.pausedBots.filter((bot) => bot.quotaExhausted)];
  if (listed.length > 0) return listed.map((bot) => botRow(bot, current));
  const name = bots.signedIn ? "New Bot" : "Sign in to create Bots";
  return [
    {
      ...PLAIN_ROW,
      key: "bot:new",
      target: { kind: "newBot" },
      name,
      icon: "plus",
      off: true,
      tip: name,
    },
  ];
}

function botRow(bot: SidebarBotItemSliceVm, current: SidebarCurrent): SidebarRow {
  const offline = bot.offlineComputerName !== null;
  const off = isBotQuiet(bot);
  return {
    ...PLAIN_ROW,
    key: `bot:${bot.botId}`,
    target: { kind: "bot", bot },
    name: bot.name,
    bot: { seed: bot.avatarSeed, tone: off ? null : bot.avatarTone },
    selected: current.route !== "" && current.route === bot.route,
    unread: bot.unread && !off,
    off,
    extra: offline ? "Offline" : off ? "Paused" : "",
    tip: offline
      ? `${bot.name}, ${bot.offlineComputerName} is offline`
      : bot.quotaExhausted
        ? `${bot.name}, cloud time used up today`
        : bot.name,
  };
}
