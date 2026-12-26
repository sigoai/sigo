import type { BotSummary } from "@sigo/bots/contract";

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
