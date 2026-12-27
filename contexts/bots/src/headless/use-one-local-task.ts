import { useState } from "react";

import { answerKey, type LocalTaskAnswer, type LocalTaskCard } from "./local-task-cards.ts";
import type { GivenAnswer, LocalTaskCards } from "./use-local-task-cards.ts";

export interface OneLocalTask {
  /** Undefined while the Tasks are read, and when nothing is left to decide. */
  readonly card: LocalTaskCard | undefined;
  /** This device settled it, so there is nothing more to see. */
  readonly done: boolean;
  /** Why the answer given here was not carried out; its card is on screen again unless it is gone. */
  readonly notSent: string | undefined;
  /** The person has read `notSent`. */
  readonly dismiss: () => void;
  /** `card` is the one that the person answered, also when another one is shown by now. */
  readonly answer: (card: LocalTaskCard, answer: LocalTaskAnswer) => void;
  /** Goes on to the result that replaced the shown one. */
  readonly showNewer: (() => void) | undefined;
}

/**
 * What one Task asks, away from its conversation. It stays on the card that the person looks at, also
 * when another device answers it.
 */
export function useOneLocalTask(
  { cards, answer, outcomeOf }: Pick<LocalTaskCards, "cards" | "answer" | "outcomeOf">,
  taskId: string,
): OneLocalTask {
  const [shownKey, setShownKey] = useState<string>();
  const [given, setGiven] = useState<{
    readonly press: GivenAnswer;
    readonly card: LocalTaskCard;
    readonly answer: LocalTaskAnswer;
  }>();
  const outcome = given && outcomeOf(given.press);
  const notSent = outcome?.state === "not_sent" ? outcome.reason : undefined;

  const ofTask = cards.filter(({ task }) => task.id === taskId);
  const shown = ofTask.find(({ key }) => key === shownKey);
  // What was not sent is told where it belongs, and not on another question of the Task.
  const answered =
    given && notSent !== undefined
      ? (other: LocalTaskCard) =>
          answerKey(other, given.answer) === answerKey(given.card, given.answer)
      : undefined;
  const card = shown ?? ofTask.find((other) => other.open && (answered?.(other) ?? true));
  if (card && card.key !== shownKey) setShownKey(card.key);

  let showNewer: (() => void) | undefined;
  if (card?.kind === "review" && card.view.review.state === "superseded") {
    const { by } = card.view.review;
    const newer = ofTask.find((other) => other.kind === "review" && other.view.revision === by);
    if (newer)
      showNewer = () => {
        setGiven(undefined);
        setShownKey(newer.key);
      };
  }
  return {
    card,
    // Changes that were discarded leave no card behind.
    done: outcome?.state === "arrived" && !(card?.open && card.key === given?.card.key),
    notSent,
    dismiss: () => setGiven(undefined),
    answer(on, value) {
      const press = answer(on, value);
      setGiven(press && { press, card: on, answer: value });
    },
    showNewer,
  };
}
