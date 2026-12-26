import { useState } from "react";

import type { AgentRequestAnswer, AgentRequestQuestion } from "../contract.ts";

export interface AgentRequestAnswers {
  /** One answer for every question, in their order. */
  readonly answers: readonly AgentRequestAnswer[];
  /** Every question has an answer. */
  readonly complete: boolean;
  /** Chooses the option, or takes it back. */
  readonly choose: (question: number, option: number) => void;
  readonly write: (question: number, text: string) => void;
}

const NO_ANSWER: AgentRequestAnswer = { options: [], text: "" };

/** What the owner has filled in for `questions` and not sent. */
export function useAgentRequestAnswers(
  questions: readonly AgentRequestQuestion[],
): AgentRequestAnswers {
  const [drafts, setDrafts] = useState<ReadonlyMap<number, AgentRequestAnswer>>(new Map());
  const answers = questions.map((_, at) => drafts.get(at) ?? NO_ANSWER);

  function change(at: number, next: (answer: AgentRequestAnswer) => AgentRequestAnswer) {
    setDrafts((shown) => new Map(shown).set(at, next(shown.get(at) ?? NO_ANSWER)));
  }

  return {
    answers,
    complete: answers.every(({ options, text }) => options.length > 0 || text.trim() !== ""),
    choose(at, option) {
      const several = questions[at]?.several ?? false;
      change(at, ({ options, text }) => {
        const others = several ? options.filter((other) => other !== option) : [];
        const chosen = options.includes(option) ? others : [...others, option];
        // One question that takes one answer takes no words as well.
        return { options: chosen.toSorted((a, b) => a - b), text: several ? text : "" };
      });
    },
    write(at, text) {
      const several = questions[at]?.several ?? false;
      change(at, ({ options }) => ({ options: several ? options : [], text }));
    },
  };
}
