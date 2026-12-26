import type { BotSummary } from "@sigo/bots/contract";
import type { ComponentProps } from "react";

import { BotLendCards } from "./bot-lend-cards.tsx";
import { BotLocalTaskCards } from "./bot-local-task-cards.tsx";

/** Everything a Bot shows about its Local Tasks: the terminals it was lent, then what they led to. */
export function BotTaskCards({
  bot,
  tasks,
  onOpenTerminal,
  onOpenPreview,
}: {
  readonly bot: BotSummary;
  readonly tasks: ComponentProps<typeof BotLocalTaskCards>["tasks"] & {
    /** Where the Bot runs. */
    readonly place: Pick<
      ComponentProps<typeof BotLendCards>,
      "environmentId" | "computer" | "live"
    >;
  };
  readonly onOpenTerminal: ComponentProps<typeof BotLocalTaskCards>["onOpenTerminal"];
  readonly onOpenPreview: ComponentProps<typeof BotLocalTaskCards>["onOpenPreview"];
}) {
  return (
    <>
      <BotLendCards {...tasks.place} target={tasks.target} bot={bot} />
      <BotLocalTaskCards
        botName={bot.name}
        tasks={tasks}
        onOpenTerminal={onOpenTerminal}
        onOpenPreview={onOpenPreview}
      />
    </>
  );
}
