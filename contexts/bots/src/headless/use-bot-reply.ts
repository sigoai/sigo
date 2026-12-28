import { useEffect, useEffectEvent, useState } from "react";

import type { AgentRequestAnswer, BotDecisionAnswer, BotDecisionCardView } from "../contract.ts";
import { askReply, type BotAsk } from "./bot-asks.ts";
import type { LocalTaskAnswer, LocalTaskCard } from "./local-task-cards.ts";
import type { GivenAnswer, LocalTaskCards } from "./use-local-task-cards.ts";
import { useRequestSteps, type RequestSteps } from "./use-request-steps.ts";

export interface BotReply {
  /** The questions of the agent that asks. */
  readonly steps: RequestSteps;
  /** The words answer something, so they need no model of the Bot. */
  readonly answers: boolean;
  /** Options that leave with Send. */
  readonly ticked: number;
  /** Unset for an ordinary message to the Bot. */
  readonly placeholder: string | undefined;
  readonly send: (words: string) => void;
  readonly answerTask: (card: LocalTaskCard, answer: LocalTaskAnswer) => void;
}

/** Words on their way to a Task. They come back to the field when they did not arrive. */
interface SentWords {
  readonly given: GivenAnswer;
  readonly text: string;
  readonly changesTo: LocalTaskCard | undefined;
}

/**
 * The message field of a Bot: what is written belongs to what is asked above it, else it is a message (decision 0225).
 * The Web page and the phone send the same words to the same place.
 */
export function useBotReply({
  ask,
  tasks,
  changesTo,
  onChangesTo,
  draft,
  onDraftChange,
  onSend,
  onReplyCard,
  onAnswerCard,
}: {
  readonly ask: BotAsk | undefined;
  readonly tasks: Pick<LocalTaskCards, "answer" | "outcomeOf">;
  /** The result whose `Request changes…` was pressed: the next words are for it. */
  readonly changesTo: LocalTaskCard | undefined;
  readonly onChangesTo: (card: LocalTaskCard | undefined) => void;
  readonly draft: string;
  readonly onDraftChange: (text: string) => void;
  readonly onSend: (text: string) => void;
  /** Answers the question of the Bot with words. */
  readonly onReplyCard: (cardId: string, text: string) => void;
  readonly onAnswerCard: (card: BotDecisionCardView, answer: BotDecisionAnswer) => void;
}): BotReply {
  const [sent, setSent] = useState<SentWords>();
  const questions =
    ask?.from === "task" && ask.card.kind === "request" && ask.card.view.ask.kind === "questions"
      ? ask.card.view.ask.questions
      : [];
  const steps = useRequestSteps(ask?.key ?? "", questions, answerQuestions);
  const reply = ask && askReply(ask, steps.step);

  function answerTask(card: LocalTaskCard, answer: LocalTaskAnswer, text = "") {
    const given = tasks.answer(card, answer);
    if (given && text) setSent({ given, text, changesTo });
  }

  function answerQuestions(answers: readonly AgentRequestAnswer[]) {
    if (ask?.from === "task")
      answerTask(ask.card, { kind: "answer", answers }, answers.at(-1)?.text);
  }

  function send(text: string) {
    if (changesTo) {
      answerTask(changesTo, { kind: "request_changes", feedback: text }, text);
      return onChangesTo(undefined);
    }
    if (!ask || !reply) return onSend(text);
    if (reply.to === "question") return text ? steps.submitWords(text) : steps.submit();
    if (ask.from === "task") {
      if (reply.to === "task") answerTask(ask.card, reply.answer(text), text);
      return;
    }
    if (reply.to === "bot_question") onReplyCard(ask.card.id, text);
    else if (reply.to === "bot") onAnswerCard(ask.card, reply.answer(text));
  }

  const lost = sent !== undefined && tasks.outcomeOf(sent.given).state === "not_sent";
  const giveBack = useEffectEvent(() => {
    if (!sent) return;
    // What was written since then is not thrown away.
    if (!draft.trim()) {
      onDraftChange(sent.text);
      if (sent.changesTo) onChangesTo(sent.changesTo);
    }
    setSent(undefined);
  });
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- The outcome comes from the mutation cache, and the words belong to the field of the page.
    if (lost) giveBack();
  }, [lost]);

  return {
    steps,
    answers: changesTo !== undefined || reply !== undefined,
    ticked:
      !changesTo && reply?.to === "question" && questions[steps.step]?.several
        ? steps.chosen.length
        : 0,
    placeholder: changesTo ? "What should change?" : reply?.placeholder,
    send,
    answerTask: (card, answer) => answerTask(card, answer),
  };
}
