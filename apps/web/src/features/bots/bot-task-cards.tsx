import type { BotSummary } from "@sigo/bots/contract";
import type { ComponentProps } from "react";

import { BotLendCards } from "./bot-lend-cards.tsx";
import { BotLocalTaskCards } from "./bot-local-task-cards.tsx";

type LendCardsProps = ComponentProps<typeof BotLendCards>;

/** Everything a Bot shows about its Local Tasks: the terminals it was lent, then what they led to. */
export function BotTaskCards({
  place,
  bot,
  controller,
}: {
  readonly place: Pick<LendCardsProps, "environmentId" | "computer" | "live">;
  readonly bot: BotSummary;
  readonly controller: {
    readonly target: LendCardsProps["target"];
    readonly localTasks: ComponentProps<typeof BotLocalTaskCards>["tasks"];
  };
}) {
  return (
    <>
      <BotLendCards {...place} target={controller.target} bot={bot} />
      <BotLocalTaskCards botName={bot.name} tasks={controller.localTasks} />
    </>
  );
}
