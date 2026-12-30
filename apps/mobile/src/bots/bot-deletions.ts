// Deleting a Bot leads back to the list at once (IOSBotsList board `deleting|deleted`): the list shows it while the
// computer has not answered, and then says that the Bot is gone.
import { createStore } from "@sigo/state";
import { AccessibilityInfo, Alert } from "react-native";

import { botRowKey } from "./bot-rows.ts";

const NOTICE_MS = 4_000;

export interface BotDeletions {
  /** The keys of the rows whose computer has not answered yet. */
  readonly deleting: ReadonlySet<string>;
  /** What has just happened, such as `Nova deleted`. */
  readonly notice?: string;
}

export const botDeletionsStore = createStore<BotDeletions>(() => ({ deleting: new Set() }), {
  register: true,
});

export async function deleteBotFromList(
  bot: { readonly environmentId: string; readonly botId: string; readonly name: string },
  remove: () => Promise<void>,
): Promise<void> {
  const key = botRowKey(bot.environmentId, bot.botId);
  const mark = (busy: boolean, notice?: string) =>
    botDeletionsStore.setState(({ deleting }) => {
      const next = new Set(deleting);
      if (busy) next.add(key);
      else next.delete(key);
      return { deleting: next, ...(notice !== undefined && { notice }) };
    });
  mark(true);
  try {
    await remove();
  } catch {
    mark(false);
    Alert.alert(
      `Could not delete ${bot.name}`,
      `Check the connection to ${bot.name} and try again.`,
    );
    return;
  }
  const notice = `${bot.name} deleted`;
  mark(false, notice);
  AccessibilityInfo.announceForAccessibility(notice);
  setTimeout(() => {
    const { deleting, notice: shown } = botDeletionsStore.getState();
    // A later deletion has its own notice and its own time.
    if (shown === notice) botDeletionsStore.setState({ deleting }, true);
  }, NOTICE_MS);
}
