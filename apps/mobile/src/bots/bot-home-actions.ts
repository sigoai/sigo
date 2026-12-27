import type { LocalTaskResultRow } from "@sigo/bots/contract";
import type { BotSummary } from "@sigo/bots/contract";
import { resultChanges, type LocalTaskCard, type ReviewChangesRef } from "@sigo/bots/headless";

import type { BotHomePanelProps } from "./bot-home-sheet.tsx";
import type { BotConversationActions } from "./use-bot-conversation.ts";

/** The autonomy, guardrail, and pause changes of Bot settings, bound to one Bot. */
export function botHomeActions(
  {
    updatePolicy,
    updateBotAction,
  }: Pick<BotConversationActions, "updatePolicy" | "updateBotAction">,
  bot: BotSummary,
): Pick<BotHomePanelProps, "onUpdateAutonomy" | "onToggleGuardrail" | "onTogglePause"> {
  return {
    onUpdateAutonomy: (autonomyLevel) => updatePolicy({ autonomyLevel }),
    onToggleGuardrail: (ruleId, enabled) =>
      updatePolicy({
        guardrails: bot.guardrails.map((rule) =>
          rule.id === ruleId ? { ...rule, enabled } : rule,
        ),
      }),
    onTogglePause: () => updateBotAction(bot.status === "paused" ? "resume" : "pause"),
  };
}

/** What a press on a Task of Bot home leads to. */
export function botHomeTaskLinks(
  cards: readonly LocalTaskCard[],
  results: readonly LocalTaskResultRow[],
  go: {
    readonly showCards: (taskId: string) => void;
    readonly openChanges: (changes: ReviewChangesRef) => void;
  },
) {
  /** Its cards in the chat, when it has any there. */
  const showInChat = (taskId: string) =>
    cards.some(({ task }) => task.id === taskId) ? () => go.showCards(taskId) : undefined;
  return {
    showInChat,
    /** Its cards in the chat, or else the files of its result. */
    open: (taskId: string) => {
      const result = results.find((item) => item.taskId === taskId);
      const files = result && resultChanges(result);
      return showInChat(taskId) ?? (files && (() => go.openChanges(files)));
    },
  };
}
