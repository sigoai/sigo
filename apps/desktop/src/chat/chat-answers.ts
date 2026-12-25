import { type Accessor, computed, signal } from "nsh";

import type { ChatSession } from "./chat-session.ts";
import type { ChatAnswer, ChatOption, ChatQuestion, ChatRequest } from "./chat-state.ts";

interface Progress {
  readonly requestId: string;
  readonly step: number;
  readonly answers: ReadonlyMap<string, ChatAnswer>;
  /** The answers are on their way, or in: the card has left (rule A11). */
  readonly given: boolean;
  /** Why the last try did not go in. */
  readonly problem: string;
}

/** The answers to one request. Its questions come one by one and are answered together (rule A19). */
export interface ChatAnswers {
  /** The request that still waits for this person. */
  readonly request: Accessor<ChatRequest | null>;
  readonly question: Accessor<ChatQuestion | null>;
  /** From 0. */
  readonly step: Accessor<number>;
  /** The options ticked in a question that takes several. */
  readonly ticked: Accessor<readonly string[]>;
  readonly problem: Accessor<string>;
  readonly choose: (option: ChatOption) => void;
  /** Answers with the ticked options, the person's own words, or both. False: it did not go in. */
  readonly submit: (words: string) => Promise<boolean>;
  readonly back: () => void;
}

export function createChatAnswers(
  asked: Accessor<ChatRequest | null>,
  answer: ChatSession["answer"],
): ChatAnswers {
  const stored = signal<Progress | null>(null);
  const progress = computed<Progress>(() => {
    const requestId = asked()?.id ?? "";
    const before = stored();
    return before?.requestId === requestId
      ? before
      : { requestId, step: 0, answers: new Map(), given: false, problem: "" };
  });
  const request = computed(() => (progress().given ? null : asked()));
  const question = computed(() => request()?.questions[progress().step] ?? null);
  const ticked = computed<readonly string[]>(() => {
    const current = question();
    return current?.several ? (progress().answers.get(current.id)?.optionIds ?? []) : [];
  });

  const take = async (given: ChatAnswer): Promise<boolean> => {
    const current = progress();
    const questions = request()?.questions ?? [];
    if (questions.length === 0) return false;
    const answers = new Map(current.answers).set(given.questionId, given);
    if (current.step < questions.length - 1) {
      stored.set({ ...current, answers, step: current.step + 1, problem: "" });
      return true;
    }
    stored.set({ ...current, answers, given: true, problem: "" });
    const refusal = await answer(
      current.requestId,
      questions.flatMap(({ id }) => answers.get(id) ?? []),
    );
    if (refusal === null) return true;
    stored.update((now) =>
      now?.requestId === current.requestId ? { ...now, given: false, problem: refusal.text } : now,
    );
    return false;
  };

  return {
    request,
    question,
    step: computed(() => progress().step),
    ticked,
    problem: computed(() => progress().problem),
    choose: (option) => {
      const current = question();
      if (!current) return;
      if (!current.several) {
        void take({ questionId: current.id, optionIds: [option.id], text: "" });
        return;
      }
      const optionIds = ticked().includes(option.id)
        ? ticked().filter((id) => id !== option.id)
        : [...ticked(), option.id];
      const answers = new Map(progress().answers);
      answers.set(current.id, { questionId: current.id, optionIds, text: "" });
      stored.set({ ...progress(), answers });
    },
    submit: async (words) => {
      const current = question();
      if (!current || (words === "" && ticked().length === 0)) return false;
      return take({ questionId: current.id, optionIds: ticked(), text: words });
    },
    back: () => {
      const current = progress();
      if (current.step > 0) stored.set({ ...current, step: current.step - 1, problem: "" });
    },
  };
}
