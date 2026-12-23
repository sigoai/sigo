import type {
  InboxEntrySliceVm,
  InboxTargetVm,
  SidebarBotItemSliceVm,
  SidebarBotsSliceVm,
} from "sigo-native";

import { markOf, rollUp, type SidebarRow } from "./sidebar-row.ts";
import type { SidebarCurrent } from "./sidebar-tree.ts";

/** What every row of the Bots group has in common. */
const BOT_ROW = {
  level: 0,
  program: "",
  unread: false,
  expanded: null,
  addLabel: "",
  addOff: false,
  retryLabel: "",
  last: false,
} as const;

/** The Bots group: every Bot in use, or one row that says how to get the first. */
export function buildBotRows(
  bots: SidebarBotsSliceVm,
  current: SidebarCurrent,
  entries: readonly InboxEntrySliceVm[],
): readonly SidebarRow[] {
  const listed = [...bots.activeBots, ...bots.pausedBots.filter((bot) => bot.quotaExhausted)];
  if (listed.length > 0) return listed.map((bot) => botRow(bot, current, entries));
  const name = bots.signedIn ? "New Bot" : "Sign in to create Bots";
  return [
    {
      ...BOT_ROW,
      key: "bot:new",
      target: { kind: "newBot" },
      name,
      icon: "plus",
      selected: false,
      off: true,
      mark: null,
      extra: "",
      tip: name,
    },
  ];
}

function tasksOf(bot: SidebarBotItemSliceVm, entries: readonly InboxEntrySliceVm[]) {
  return entries.filter(
    ({ target }) =>
      target.kind === "botTask" &&
      target.botId === bot.botId &&
      target.environmentId === bot.environmentId,
  );
}

/** The newest result of a Bot that nobody has seen. Opening it marks it read, as on Home. */
export function unseenResultOf(
  bot: SidebarBotItemSliceVm,
  entries: readonly InboxEntrySliceVm[],
): InboxTargetVm | undefined {
  return tasksOf(bot, entries).find((entry) => entry.state === "Done" && entry.unread)?.target;
}

function botRow(
  bot: SidebarBotItemSliceVm,
  current: SidebarCurrent,
  entries: readonly InboxEntrySliceVm[],
): SidebarRow {
  const offline = bot.offlineComputerName !== null;
  const paused = bot.quotaExhausted || bot.paused;
  const off = offline || paused;
  const tasks = tasksOf(bot, entries);
  return {
    ...BOT_ROW,
    key: `bot:${bot.botId}`,
    target: { kind: "bot", bot },
    name: bot.name,
    icon: "bot",
    selected: current.route !== "" && current.route === bot.route,
    unread: bot.unread && !off,
    off,
    mark: off
      ? null
      : bot.needsYouCount > 0
        ? "needs"
        : rollUp(tasks.map((entry) => markOf(entry, false))),
    extra: offline ? "Offline" : paused ? "Paused" : "",
    tip: offline
      ? `${bot.name}, ${bot.offlineComputerName} is offline`
      : bot.quotaExhausted
        ? `${bot.name}, cloud time used up today`
        : bot.name,
  };
}
