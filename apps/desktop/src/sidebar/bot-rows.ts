import type { SidebarBotItemSliceVm, SidebarBotsSliceVm } from "sigo-native";

import { botPage, firstBotPage, type PageToOpen } from "../navigation/open-place.ts";
import type { PageSelection } from "../navigation/page-selection.ts";
import { AGENT_STATE_WORDS, type AgentMarkState, agentMarkState } from "../ui/index.ts";
import type { SidebarBotMark } from "./sidebar-row.ts";
import { formatRelativeTime } from "./spaces-model.ts";

export interface BotRowVm {
  readonly key: string;
  readonly name: string;
  /** What it asks or does now, or why it does nothing. */
  readonly line: string;
  /** `null` for a Task that the person supervises without a Bot. */
  readonly face: SidebarBotMark | null;
  readonly unread: boolean;
  readonly quiet: boolean;
  readonly state: AgentMarkState | null;
  readonly time: string;
  readonly page: PageToOpen;
  /** What its menu is about; `null` for a row without one. */
  readonly bot: SidebarBotItemSliceVm | null;
}

const botKey = (environmentId: string, botId: string) => `bot:${environmentId}:${botId}`;
const FIRST_BOT = "bot:first";

/** Key of the row that the page in front selects, or empty. */
export function selectedBotRow(selection: PageSelection): string {
  if (selection.kind === "bot") return botKey(selection.environmentId, selection.botId);
  return selection.kind === "firstBot" ? FIRST_BOT : "";
}

const since = (sinceMs: number | null | undefined, nowMs: number) =>
  sinceMs ? formatRelativeTime(sinceMs, nowMs) : "";

/**
 * The Bots of every computer (decision 0227): Tasks without a Bot that wait, then the Bots. The
 * number on the icon always leads to a row, so a hidden Bot is listed while it needs the person.
 */
export function buildBotRows(
  { bots, firstBot, ownTasks }: SidebarBotsSliceVm,
  selected: string,
  nowMs: number,
): readonly BotRowVm[] {
  const tasks = ownTasks.map(({ taskId, title, line, sinceMs, route }): BotRowVm => ({
    key: `task:${taskId}`,
    name: title,
    line,
    face: null,
    unread: false,
    quiet: false,
    state: "needs",
    time: since(sinceMs, nowMs),
    page: { tabId: `task:${taskId}`, route, title },
    bot: null,
  }));
  const listed = bots
    .map((bot): BotRowVm => {
      const { avatarSeed: seed, avatarTone, quiet } = bot;
      return {
        key: botKey(bot.environmentId, bot.botId),
        name: bot.name,
        line: bot.line,
        face: { seed, tone: quiet ? null : avatarTone },
        unread: bot.unread,
        quiet,
        state: bot.activity ? agentMarkState(bot.activity) : null,
        time: since(bot.sinceMs, nowMs),
        page: botPage(bot),
        bot,
      };
    })
    .filter(({ key, state, bot }) => !bot?.hidden || state === "needs" || key === selected);
  const first: readonly BotRowVm[] = firstBot
    ? [
        {
          key: FIRST_BOT,
          name: firstBot.name,
          line: "Nothing to do",
          face: { seed: firstBot.avatarSeed, tone: firstBot.avatarTone },
          unread: false,
          quiet: false,
          state: null,
          time: "",
          page: firstBotPage(firstBot),
          bot: null,
        },
      ]
    : [];
  return [...tasks, ...listed, ...first];
}

export function describeBotRow({ name, line, state, unread, time }: BotRowVm): string {
  return [name, state ? AGENT_STATE_WORDS[state] : "", unread ? "Unread" : "", line, time]
    .filter(Boolean)
    .join(", ");
}
