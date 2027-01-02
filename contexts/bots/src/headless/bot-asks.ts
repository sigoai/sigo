// What stands in the card at the bottom of a Bot's conversation: what the Bot asks, or one of its agents (decision
// 0225). The Web page and the phone read the same order and the same words.
import {
  isToldByMessage,
  isTurnErrorCard,
  ownWords,
  type BotDecisionAnswer,
  type BotDecisionCardView,
  type LocalTask,
} from "../contract.ts";
import type { LocalTaskAnswer, LocalTaskCard } from "./local-task-cards.ts";

export type TaskAskCard = Extract<LocalTaskCard, { readonly kind: "request" | "failure" }>;

export type BotAsk = { readonly key: string; readonly since: number } & (
  | { readonly from: "bot"; readonly card: BotDecisionCardView }
  | { readonly from: "task"; readonly card: TaskAskCard }
);

/**
 * Everything that waits for the owner, the one that waits longest first, and what the Bot only offers (a setting, its
 * services) last: no work waits for that. A result is no ask: it is looked at.
 */
export function waitingAsks(
  decisions: readonly BotDecisionCardView[],
  taskCards: readonly LocalTaskCard[],
  options: {
    /** The Bot answers again, so an older turn without an answer is no longer the next step. */
    readonly answering: boolean;
    /** The Task whose ask the person went to; it comes before the others. */
    readonly taskId?: string | undefined;
    /** The ask that a link led to. */
    readonly linked?: string | undefined;
  },
): readonly BotAsk[] {
  const ofBot = decisions
    // Cards about a result, and old ones about a Task, are history: `Review` and failures took their place.
    .filter((card) => card.kind !== "delivery" && (card.kind !== "error" || isTurnErrorCard(card)))
    .filter((card) => card.status === "pending" && !(options.answering && card.kind === "error"))
    .map((card): BotAsk => ({ from: "bot", key: card.id, since: card.createdAt, card }));
  const ofTasks = taskCards
    .filter((card): card is TaskAskCard => isTaskAsk(card) && card.open)
    .map((card): BotAsk => ({ from: "task", key: card.key, since: askedAt(card), card }));
  const late = (ask: BotAsk) =>
    Number(
      ask.key !== options.linked &&
        (!options.taskId || ask.from !== "task" || ask.card.task.id !== options.taskId),
    );
  const offer = (ask: BotAsk) =>
    Number(ask.from === "bot" && (ask.card.kind === "setting" || ask.card.kind === "new_bot"));
  const serviceOrder = (ask: BotAsk) =>
    ask.from === "bot" && ask.card.kind === "connector" ? (ask.card.payload.proposalOrder ?? 0) : 0;
  return [...ofBot, ...ofTasks].toSorted(
    (a, b) =>
      late(a) - late(b) ||
      offer(a) - offer(b) ||
      a.since - b.since ||
      serviceOrder(a) - serviceOrder(b),
  );
}

/**
 * What stands in the card at the bottom. What a message says under itself stands there only (decision 0272). A message
 * about a Task stands on the page of the Task, so Main asks for it.
 */
export function asksInCard(...waiting: Parameters<typeof waitingAsks>): readonly BotAsk[] {
  return waitingAsks(...waiting).filter(
    (ask) => ask.from === "task" || ask.card.inTaskConversation || !isToldByMessage(ask.card),
  );
}

/** An open one is asked at the bottom, so in the text it only leaves its line. */
export function isTaskAsk(card: LocalTaskCard): card is TaskAskCard {
  return card.kind === "request" || card.kind === "failure";
}

function askedAt(card: TaskAskCard): number {
  const task: LocalTask = card.task;
  if (card.kind === "request")
    return task.agentRequests.find(({ id }) => id === card.requestId)?.askedAt ?? 0;
  const attempt = task.attempts.find(({ id }) => id === card.attemptId);
  return attempt?.endedAt ?? attempt?.createdAt ?? 0;
}

/** What the message field takes while the ask waits. Absent: an ordinary message to the Bot. */
export type AskReply = { readonly placeholder: string } & (
  | { readonly to: "bot"; readonly answer: (words: string) => BotDecisionAnswer }
  /** A reply to the question of a Bot settles it, and the words stay in the conversation. */
  | { readonly to: "bot_question" }
  | { readonly to: "task"; readonly answer: (words: string) => LocalTaskAnswer }
  /** It answers the shown question of an agent (`useRequestSteps`). */
  | { readonly to: "question" }
);

const ANSWER = "answer in your own words";
const INSTEAD = "Or say what to do instead";

/** `step` is the shown question of an agent that asks several. */
export function askReply(ask: BotAsk, step = 0): AskReply | undefined {
  if (ask.from === "bot") {
    const { card } = ask;
    // A proposed Task is started or not, in Sigo only (decision 0219).
    if (card.kind === "question" && !card.payload.proposal)
      return {
        to: "bot_question",
        placeholder: card.payload.options.length > 0 ? `Or ${ANSWER}` : "Answer in your own words",
      };
    if (card.kind === "guardrail")
      return {
        to: "bot",
        placeholder: INSTEAD,
        answer: (note) => ({ decision: "reject", note }),
      };
    return undefined;
  }
  const { card } = ask;
  if (card.kind === "failure")
    return {
      to: "task",
      // An agent that gave up offers nothing to press but to give the Task up as well.
      placeholder:
        card.view.cause.kind === "gave_up" ? "Say what to try next" : "Or say what to try next",
      answer: (text) => ({ kind: "tell", text }),
    };
  const asked = card.view.ask;
  if (!ownWords(asked, step)) return undefined;
  const permission = asked.kind === "questions" && asked.permission;
  return { to: "question", placeholder: permission ? INSTEAD : `Or ${ANSWER}` };
}
