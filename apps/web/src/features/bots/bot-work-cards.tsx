import type { LocalTaskRow } from "@sigo/bots/contract";
import type { ComponentProps } from "react";

import { BotLendCards, type BotLend } from "./bot-lend-cards.tsx";
import { BotLocalTaskCards } from "./bot-local-task-cards.tsx";
import type { BotLocalTasks } from "./bots-api.ts";

/** Everything a Bot shows about its Local Tasks: the terminals it was lent, then what they led to. */
export function BotWorkCards({
  botName,
  rows,
  tasks,
  lend,
  ...ways
}: Omit<ComponentProps<typeof BotLocalTaskCards>, "tasks"> & {
  readonly rows: readonly LocalTaskRow[];
  readonly tasks: ComponentProps<typeof BotLocalTaskCards>["tasks"] &
    Pick<BotLocalTasks, "tasks" | "place">;
  readonly lend: BotLend | undefined;
}) {
  // A lent terminal has a card of its own above, with the words of its Task.
  const lent = new Set(tasks.tasks?.flatMap((task) => (task.lent ? [task.id] : [])));
  return (
    <>
      {lend && (
        <BotLendCards target={tasks.target} place={tasks.place} lend={lend} botName={botName} />
      )}
      <BotLocalTaskCards
        {...ways}
        botName={botName}
        rows={rows.filter(({ id }) => !lent.has(id))}
        tasks={tasks}
      />
    </>
  );
}
