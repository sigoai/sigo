import { useState } from "react";

/** Where a card is in several questions, and what moves it on. */
export interface QuestionSteps {
  /** The question shown, from 0. */
  readonly step: number;
  readonly last: boolean;
  /** The shown question's picked option keys. */
  readonly chosen: readonly string[];
  readonly multiple: boolean;
  /** Picks an option: a single choice moves on with it, a multiple choice toggles it. */
  readonly choose: (key: string) => void;
  /** Moves a multiple choice on, or answers every question after the last. */
  readonly advance: () => void;
  readonly back: () => void;
}

/**
 * Several questions asked one after another on a card (decision 0141). A single choice moves on as soon as it is
 * picked; a multiple choice toggles its options and moves on with `advance`. `back` returns to the question before,
 * its pick kept. The last answer hands every question's picked keys, in question order, to `onAnswer` at once, so
 * nothing reaches the agent while the user is still choosing. Shared by Chat's request card and the Bot card.
 */
export function useQuestionSteps(
  questions: readonly { readonly multiple?: boolean | undefined }[],
  onAnswer: (picks: readonly (readonly string[])[]) => void,
): QuestionSteps {
  const [step, setStep] = useState(0);
  const [picks, setPicks] = useState<readonly (readonly string[])[]>(() => questions.map(() => []));
  const last = step === questions.length - 1;
  const chosen = picks[step] ?? [];
  const multiple = questions[step]?.multiple === true;
  function advance(next: readonly (readonly string[])[] = picks) {
    if (last) onAnswer(next);
    else setStep(step + 1);
  }
  return {
    step,
    last,
    chosen,
    multiple,
    advance: () => advance(),
    back: () => setStep(Math.max(0, step - 1)),
    choose: (key: string) => {
      const mine = !multiple
        ? [key]
        : chosen.includes(key)
          ? chosen.filter((item) => item !== key)
          : [...chosen, key];
      const next = picks.map((item, index) => (index === step ? mine : item));
      setPicks(next);
      if (!multiple) advance(next);
    },
  };
}
