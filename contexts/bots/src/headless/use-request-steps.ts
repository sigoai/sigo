import { useState } from "react";

import type { AgentRequestAnswer, AgentRequestQuestion } from "../contract.ts";

export interface RequestSteps {
  /** The question shown, from 0. */
  readonly step: number;
  readonly last: boolean;
  /** Places of the options taken in it, in their order. */
  readonly chosen: readonly number[];
  /** The person's own words for it, undefined while their field is closed. They stay until the card is settled. */
  readonly words: string | undefined;
  readonly write: (words: string | undefined) => void;
  /** Takes the option and goes on, or marks it when several fit. */
  readonly choose: (option: number) => void;
  /** There is something to go on with. */
  readonly canSubmit: boolean;
  /** Goes on with what is marked, the person's own words, or both. */
  readonly submit: () => void;
  /** Goes on with words written somewhere else, and what is marked. */
  readonly submitWords: (words: string) => void;
  /** Undefined at the first question. */
  readonly back: (() => void) | undefined;
}

const NO_ANSWER: AgentRequestAnswer = { options: [], text: "" };

interface Progress {
  readonly requestId: string;
  readonly step: number;
  readonly given: readonly AgentRequestAnswer[];
  readonly written: ReadonlyMap<number, string>;
}

/**
 * Asks the questions one by one and hands over all answers at once, after the last (rule A19). Another request starts
 * at its first question, also when the same place shows it.
 */
export function useRequestSteps(
  requestId: string,
  questions: readonly AgentRequestQuestion[],
  onAnswer: (answers: readonly AgentRequestAnswer[]) => void,
): RequestSteps {
  const [stored, setStored] = useState<Progress>();
  const progress: Progress =
    stored?.requestId === requestId
      ? stored
      : { requestId, step: 0, given: [], written: new Map() };
  const { step, given, written } = progress;
  const several = questions[step]?.several ?? false;
  const last = step >= questions.length - 1;
  const chosen = given[step]?.options ?? [];
  const words = written.get(step);
  const text = words?.trim() ?? "";
  const canSubmit = text !== "" || (several && chosen.length > 0);

  function answer(value: AgentRequestAnswer, goOn: boolean) {
    const next = questions.map((_, at) => (at === step ? value : (given[at] ?? NO_ANSWER)));
    setStored({ ...progress, given: next, step: goOn && !last ? step + 1 : step });
    if (goOn && last) onAnswer(next);
  }

  function submitWords(said: string) {
    answer({ options: several ? chosen : [], text: said }, true);
  }

  return {
    step,
    last,
    chosen,
    words,
    write(value) {
      const next = new Map(written);
      if (value === undefined) next.delete(step);
      else next.set(step, value);
      setStored({ ...progress, written: next });
    },
    choose(option) {
      if (!several) return answer({ options: [option], text: "" }, true);
      const others = chosen.filter((other) => other !== option);
      const options = chosen.includes(option) ? others : [...chosen, option];
      return answer({ options: options.toSorted((a, b) => a - b), text: "" }, false);
    },
    canSubmit,
    submit() {
      if (canSubmit) submitWords(text);
    },
    submitWords,
    back: step > 0 ? () => setStored({ ...progress, step: step - 1 }) : undefined,
  };
}
