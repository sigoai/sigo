import type { ChatAnswer, ChatTerminal } from "@sigo/conversations/client";
import type { ChatOption, ChatQuestion, ChatRequest } from "@sigo/daemon-protocol";
import { useState } from "react";

import { useAfter } from "../chat-thread/useAfter.ts";

/** A card, or a question, that has just come up takes no tap this long, so a tap meant for what was there is lost. */
export const NEW_CARD_MS = 600;

interface Progress {
  readonly requestId: string;
  readonly step: number;
  readonly answers: ReadonlyMap<string, ChatAnswer>;
  readonly sending: boolean;
  /** Why the last try did not go in. */
  readonly problem: string;
}

export interface ChatAnswering {
  readonly question: ChatQuestion | undefined;
  /** From 0; `count` questions are asked one by one and answered together (rule A19). */
  readonly step: number;
  readonly count: number;
  /** The options ticked in the question on the card. */
  readonly ticked: readonly string[];
  readonly problem: string;
  /** Options take a tap: the card has been there for a moment and nothing is on its way. */
  readonly ready: boolean;
  readonly choose: (option: Pick<ChatOption, "id">) => void;
  /** Answers with the ticked options, the person's own words, or both. Resolves false when it did not go in. */
  readonly submit: (words: string) => Promise<boolean>;
  readonly back: () => void;
}

/** Answers one request, in Chat, on Home and in Quick reply (docs/design/rules/answering.md). */
export function useChatAnswer(
  request: ChatRequest | undefined,
  answer: ChatTerminal["answer"] | undefined,
): ChatAnswering {
  const requestId = request?.id ?? "";
  const [stored, setStored] = useState<Progress>();
  const progress: Progress =
    stored?.requestId === requestId
      ? stored
      : { requestId, step: 0, answers: new Map(), sending: false, problem: "" };
  const questions = request?.questions ?? [];
  const question = questions[progress.step];
  const settled = useAfter(NEW_CARD_MS, question && `${requestId}/${question.id}`);
  const ticked = (question && progress.answers.get(question.id)?.optionIds) ?? [];

  async function take(given: ChatAnswer): Promise<boolean> {
    if (!answer || progress.sending) return false;
    const answers = new Map(progress.answers).set(given.questionId, given);
    if (progress.step < questions.length - 1) {
      setStored({ ...progress, answers, step: progress.step + 1, problem: "" });
      return true;
    }
    setStored({ ...progress, answers, sending: true, problem: "" });
    const refusal = await answer(
      requestId,
      questions.flatMap(({ id }) => answers.get(id) ?? []),
    );
    setStored((now) =>
      now?.requestId === requestId ? { ...now, sending: false, problem: refusal?.text ?? "" } : now,
    );
    return refusal === undefined;
  }

  return {
    question,
    step: progress.step,
    count: questions.length,
    ticked,
    problem: progress.problem,
    ready: settled && !progress.sending && answer !== undefined,
    choose(option) {
      if (!question || !settled) return;
      if (!question.several) {
        void take({ questionId: question.id, optionIds: [option.id] });
        return;
      }
      const optionIds = ticked.includes(option.id)
        ? ticked.filter((id) => id !== option.id)
        : [...ticked, option.id];
      setStored({
        ...progress,
        answers: new Map(progress.answers).set(question.id, { questionId: question.id, optionIds }),
      });
    },
    async submit(words) {
      if (!question || (words === "" && ticked.length === 0)) return false;
      return take({
        questionId: question.id,
        ...(question.several && { optionIds: ticked }),
        ...(words !== "" && { text: words }),
      });
    },
    back() {
      if (progress.step > 0 && !progress.sending)
        setStored({ ...progress, step: progress.step - 1, problem: "" });
    },
  };
}
