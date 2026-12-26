import { useState } from "react";

import type { LocalTaskAnswer, LocalTaskCard } from "./local-task-cards.ts";
import type { LocalTaskCards } from "./use-local-task-cards.ts";

export interface OneLocalTask {
  /** Undefined while the Tasks are read, and when nothing is left to decide. */
  readonly card: LocalTaskCard | undefined;
  /** This device settled it, so there is nothing more to see. */
  readonly done: boolean;
  readonly answer: (answer: LocalTaskAnswer) => void;
  /** Goes on to the result that replaced the shown one. */
  readonly showNewer: (() => void) | undefined;
}

/**
 * What one Task asks, away from its conversation. It stays on the card that the person looks at, also
 * when another device answers it.
 */
export function useOneLocalTask(
  { cards, answer }: Pick<LocalTaskCards, "cards" | "answer">,
  taskId: string,
): OneLocalTask {
  const [shownKey, setShownKey] = useState<string>();
  const [answered, setAnswered] = useState(false);
  const ofTask = cards.filter(({ task }) => task.id === taskId);
  const card = ofTask.find(({ key }) => key === shownKey) ?? ofTask.find(({ open }) => open);
  if (card && card.key !== shownKey) setShownKey(card.key);

  let showNewer: (() => void) | undefined;
  if (card?.kind === "review" && card.view.review.state === "superseded") {
    const { by } = card.view.review;
    const newer = ofTask.find((other) => other.kind === "review" && other.view.revision === by);
    if (newer) showNewer = () => setShownKey(newer.key);
  }
  return {
    card,
    // Changes that were discarded leave no card behind.
    done: card ? card.answeredHere && !card.open : answered,
    answer(value) {
      if (!card) return;
      setAnswered(true);
      answer(card, value);
    },
    showNewer,
  };
}
