import type { BotSummary } from "@sigo/bots/contract";
import { freshStartCopy } from "@sigo/bots/headless";
import { useState } from "react";
import { AccessibilityInfo } from "react-native";

/** Says that the Bot forgot what is above, until the next message of the conversation. */
export function useFreshStartNotice(bot: BotSummary | null | undefined): {
  readonly notice: string | null;
  readonly show: () => void;
} {
  const [shownAt, setShownAt] = useState<{ readonly botId: string; readonly seq: number }>();
  const current =
    bot && shownAt?.botId === bot.id && shownAt.seq === bot.lastMessageSeq
      ? freshStartCopy(bot.name).done
      : null;
  return {
    notice: current,
    show() {
      if (!bot) return;
      setShownAt({ botId: bot.id, seq: bot.lastMessageSeq });
      AccessibilityInfo.announceForAccessibility(freshStartCopy(bot.name).done);
    },
  };
}
