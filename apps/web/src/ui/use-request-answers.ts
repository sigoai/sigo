import type { ChatAnswer } from "@sigo/conversations/client";
import type { ChatOption, ChatQuestion, ChatRefusal, ChatRequest } from "@sigo/daemon-protocol";
import { useState } from "react";

interface Progress {
  readonly requestId: string;
  readonly step: number;
  readonly answers: ReadonlyMap<string, ChatAnswer>;
  /** Why the last try did not go in. */
  readonly problem: string;
}

export interface RequestAnswers {
  readonly question: ChatQuestion | undefined;
  /** From 0; `count` questions come one by one and are answered together (rule A19). */
  readonly step: number;
  readonly count: number;
  /** The options ticked in this question. */
  readonly ticked: readonly string[];
  readonly problem: string;
  /** Picks the option, or ticks it when several fit. */
  readonly choose: (option: Pick<ChatOption, "id">) => void;
  /** Answers with what is ticked, the person's own words, or both. False when it did not go in. */
  readonly submit: (words: string) => Promise<boolean>;
  readonly back: () => void;
}

/** Collects the answers to one request and hands them over once, after the last question. */
export function useRequestAnswers(
  request: ChatRequest | undefined,
  answer: (requestId: string, answers: readonly ChatAnswer[]) => Promise<ChatRefusal | undefined>,
): RequestAnswers {
  const requestId = request?.id ?? "";
  const [stored, setStored] = useState<Progress>();
  const progress: Progress =
    stored?.requestId === requestId
      ? stored
      : { requestId, step: 0, answers: new Map(), problem: "" };
  const questions = request?.questions ?? [];
  const question = questions[progress.step];
  const ticked = (question && progress.answers.get(question.id)?.optionIds) ?? [];

  async function take(given: ChatAnswer): Promise<boolean> {
    const answers = new Map(progress.answers).set(given.questionId, given);
    const last = progress.step === questions.length - 1;
    setStored({ ...progress, answers, problem: "", step: progress.step + (last ? 0 : 1) });
    if (!last) return true;
    const refusal = await answer(
      requestId,
      questions.flatMap(({ id }) => answers.get(id) ?? []),
    );
    if (!refusal) return true;
    setStored((now) => (now?.requestId === requestId ? { ...now, problem: refusal.text } : now));
    return false;
  }

  return {
    question,
    step: progress.step,
    count: questions.length,
    ticked,
    problem: progress.problem,
    choose({ id }) {
      if (!question) return;
      if (!question.several) {
        void take({ questionId: question.id, optionIds: [id] });
        return;
      }
      const optionIds = ticked.includes(id)
        ? ticked.filter((other) => other !== id)
        : [...ticked, id];
      setStored({
        ...progress,
        answers: new Map(progress.answers).set(question.id, { questionId: question.id, optionIds }),
      });
    },
    async submit(words) {
      if (!question || (!words && ticked.length === 0)) return false;
      return take({
        questionId: question.id,
        ...(question.several && { optionIds: ticked }),
        ...(words && { text: words }),
      });
    },
    back() {
      if (progress.step > 0) setStored({ ...progress, step: progress.step - 1, problem: "" });
    },
  };
}
