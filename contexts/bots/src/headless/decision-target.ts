import type { BotConversationItem, BotDecisionCardView, LocalTask } from "../contract.ts";
import type { LocalTaskCard } from "./local-task-cards.ts";
import type { LocalTaskCards } from "./use-local-task-cards.ts";

export interface DecisionTarget {
  readonly itemId?: string;
  readonly taskKey?: string;
  readonly notice?: string;
}

function taskDecisionId(card: LocalTaskCard): string | undefined {
  const prefix = `task:${card.task.id}:`;
  if (card.kind === "review") return prefix + `r${card.view.revision}`;
  if (card.kind === "request") return prefix + `request:${card.requestId}`;
  if (card.kind === "failure") return prefix + `failure:${card.attemptId}`;
}

/** A settled card may have disappeared from the timeline while its Task still records it. */
function wasAsked(task: LocalTask, id: string): boolean {
  const prefix = `task:${task.id}:`;
  return (
    task.revisions.some(({ number }) => prefix + `r${number}` === id) ||
    task.agentRequests.some((request) => prefix + `request:${request.id}` === id) ||
    task.attempts.some((attempt) => attempt.failure && prefix + `failure:${attempt.id}` === id)
  );
}

/** Compare complete IDs. The contents of an opaque ID cannot identify its kind. */
export function decisionTarget(
  id: string | undefined,
  items: readonly BotConversationItem[],
  cards: ReadonlyMap<string, BotDecisionCardView>,
  tasks: Pick<LocalTaskCards, "tasks" | "cards" | "loading" | "failed">,
  offline: boolean,
): DecisionTarget | undefined {
  if (!id) return;
  if (offline) return { notice: "Computer offline. Reconnect to check this decision." };
  const settled = { notice: "This decision has already been handled." };
  const card = cards.get(id);
  if (card) {
    if (card.status !== "pending") return settled;
    const item = items.find((row) => row.kind === "decision_card" && row.cardId === id);
    if (item) return { itemId: item.id };
  }
  if (tasks.loading) return;
  if (tasks.failed) return { notice: "Could not check this decision. Try again." };
  const taskCard = tasks.cards.find((row) => taskDecisionId(row) === id);
  if (taskCard) return taskCard.open ? { taskKey: taskCard.key } : settled;
  if (tasks.tasks?.some((task) => wasAsked(task, id))) return settled;
  return { notice: "This decision could not be found." };
}
