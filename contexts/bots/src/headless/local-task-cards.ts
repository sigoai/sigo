// Which cards a Local Task has, and what an answer to one of them decides.
import {
  agentRequestView,
  delegatedAnswerView,
  failedQuestionView,
  resultPlace,
  isOpenFailure,
  isOpenRequest,
  leftoverView,
  reviewView,
  type AgentRequest,
  type AgentRequestReply,
  type AgentRequestView,
  type CapturedChanges,
  type CardOnScreen,
  type CoreTerminalRef,
  type CorrectAnswer,
  type DelegatedAnswersView,
  type DeliveryPreview,
  type FailedQuestionView,
  type FailureAnswer,
  type KeptWorktree,
  type LeftoverAnswer,
  type LeftoverChangesView,
  type LocalTask,
  type LocalTaskResultRow,
  type LocalTaskViewContext,
  type ReviewAnswer,
  type ReviewView,
  type TaskAttempt,
} from "../contract.ts";
import type { DecideLocalTask } from "./local-task-answers.ts";

/** What a Local Task shows its owner. A settled card is one line in the conversation. */
export type LocalTaskCard = {
  readonly key: string;
  readonly task: LocalTask;
  /** It waits for its owner. */
  readonly open: boolean;
  /** This device settled it. */
  readonly answeredHere: boolean;
  /** The terminal of the agent. It may be gone; the terminal list of its core says so. */
  readonly terminal?: CoreTerminalRef;
} & (
  | {
      readonly kind: "review";
      readonly view: ReviewView;
      /** What `View all changes` opens. */
      readonly changes?: ReviewChangesRef;
      readonly preview?: LivePreviewTarget;
    }
  | { readonly kind: "failure"; readonly view: FailedQuestionView; readonly attemptId: string }
  | { readonly kind: "leftover"; readonly view: LeftoverChangesView; readonly kept: KeptWorktree }
  /** An agent asks, and its Bot did not answer. */
  | { readonly kind: "request"; readonly view: AgentRequestView; readonly requestId: string }
  /** What the Bot answered for its owner. It waits for nobody. */
  | { readonly kind: "answers"; readonly view: DelegatedAnswersView }
);

/** The files that Sigo captured of one result. */
export interface ReviewChangesRef {
  readonly taskId: string;
  readonly attemptId: string;
  readonly revision: number;
  readonly captured: CapturedChanges;
}

/** What opens the files of a result, when Sigo captured them. */
export function resultChanges({
  taskId,
  attemptId,
  revision,
  captured,
}: LocalTaskResultRow): ReviewChangesRef | undefined {
  return captured && { taskId, attemptId, revision, captured };
}

/** The card of the result that replaced the one on `card`, when it is there. */
export function newerResult(
  cards: readonly LocalTaskCard[],
  card: LocalTaskCard | undefined,
): LocalTaskCard | undefined {
  if (card?.kind !== "review" || card.view.review.state !== "superseded") return undefined;
  const { by } = card.view.review;
  return cards.find(
    (other) =>
      other.kind === "review" && other.task.id === card.task.id && other.view.revision === by,
  );
}

/** The preview of one result, by the Attempt that delivered it. */
export interface LivePreviewTarget {
  readonly attemptId: string;
  readonly preview: DeliveryPreview;
}

export type LocalTaskAnswer =
  | ReviewAnswer
  | FailureAnswer
  | LeftoverAnswer
  | AgentRequestReply
  | CorrectAnswer;

/** `answers` are the ones that this kind of card can send. */
export type ReadScreen = <Answer extends string>(
  key: string,
  answers: readonly Answer[],
) => CardOnScreen<Answer> & {
  /** What this device sent and the computer took. */
  readonly sent?: { readonly answer: LocalTaskAnswer; readonly at: number };
};

/** The last that was read of each request that waited here, by the key of its card. */
export type SeenRequests = ReadonlyMap<string, AgentRequest>;

const REVIEW_ANSWERS = ["accept", "request_changes"] as const;
const FAILURE_ANSWERS = ["restart", "tell", "cancel_task"] as const;
const LEFTOVER_ANSWERS = ["follow_up", "discard"] as const;
const REQUEST_ANSWERS = ["answer", "approve", "decline"] as const;
const CORRECTIONS = ["correct"] as const;

/** Undefined when this kind of card has no such answer. */
export function decisionOf(
  card: LocalTaskCard,
  answer: LocalTaskAnswer,
): DecideLocalTask | undefined {
  const { task } = card;
  switch (answer.kind) {
    case "accept":
    case "request_changes":
      return card.kind === "review"
        ? { on: "review", task, revision: card.view.revision, answer }
        : undefined;
    case "restart":
    case "tell":
    case "cancel_task":
      return card.kind === "failure"
        ? { on: "failure", task, attemptId: card.attemptId, answer }
        : undefined;
    case "follow_up":
    case "discard":
      return card.kind === "leftover"
        ? { on: "leftover", task, kept: card.kept, answer }
        : undefined;
    case "answer":
    case "approve":
    case "decline":
      return card.kind === "request"
        ? { on: "request", task, requestId: card.requestId, answer }
        : undefined;
    case "correct":
      return card.kind === "answers" ? { on: "answers", task, answer } : undefined;
    case "retry":
    case "use_another_model":
    case "dismiss":
      return undefined;
  }
}

export const sameAnswer = (a: DecideLocalTask, b: DecideLocalTask): boolean =>
  JSON.stringify(a.answer) === JSON.stringify(b.answer);

const reviewKey = (task: LocalTask, revision: number) => `${task.id}:r${revision}`;
const failureKey = (task: LocalTask, attemptId: string) => `${task.id}:${attemptId}`;
const requestKey = (task: LocalTask, requestId: string) => `${task.id}:q:${requestId}`;
/** Without the token: an answer to the changes that were shown before is about the same Worktree. */
const leftoverKey = (task: LocalTask, attemptId: string) => `${task.id}:kept:${attemptId}`;
const correctionKey = (task: LocalTask, requestId: string) => `${task.id}:c:${requestId}`;

/** What an answer belongs to. The answers of a Bot share a card, and each is corrected by itself. */
export function answerKey(card: LocalTaskCard, answer: LocalTaskAnswer): string {
  if (answer.kind === "correct") return correctionKey(card.task, answer.requestId);
  return card.kind === "leftover" ? leftoverKey(card.task, card.kept.attemptId) : card.key;
}

/** The question that `asked` was still waits here, with the same content (rule A13). */
export function stillAsked(asked: LocalTaskCard, cards: readonly LocalTaskCard[]): boolean {
  const now = cards.find(({ key }) => key === asked.key);
  return now !== undefined && (now.open || now.kind === "answers");
}

export function openKeys(task: LocalTask): readonly string[] {
  return task.openDecisions.flatMap((open) => {
    if (open.kind === "review") return [reviewKey(task, open.revision)];
    if (open.kind === "failure") return [failureKey(task, open.attemptId)];
    return [requestKey(task, open.requestId)];
  });
}

/** `seen` with what `tasks` say now, and `seen` itself when nothing is new. */
export function seeRequests(seen: SeenRequests, tasks: readonly LocalTask[]): SeenRequests {
  const news = tasks.flatMap((task) =>
    task.agentRequests.flatMap((request): [string, AgentRequest][] => {
      const key = requestKey(task, request.id);
      const known = seen.get(key);
      return (known || isOpenRequest(task, request.id)) && known !== request
        ? [[key, request]]
        : [];
    }),
  );
  return news.length > 0 ? new Map([...seen, ...news]) : seen;
}

/** One Task in the order in which its cards came: results and failures, then what is left after Accept. */
export function taskCards(
  task: LocalTask,
  context: LocalTaskViewContext,
  onScreen: ReadScreen,
  seen: SeenRequests,
): readonly LocalTaskCard[] {
  const finished = task.state === "done" || task.state === "canceled";
  return [
    ...task.attempts.flatMap((attempt) => [
      ...(finished ? [] : answersCard(task, attempt, context, onScreen)),
      ...requestCards(task, attempt, context, onScreen, seen),
      ...outcomeCards(attempt),
    ]),
    ...task.keptWorktrees.map((kept): LocalTaskCard => {
      // Other content is another question, also for someone who was about to discard the old one.
      const answers = leftoverKey(task, kept.attemptId);
      const key = `${answers}:${kept.discardToken ?? ""}`;
      return {
        kind: "leftover",
        key,
        task,
        kept,
        open: true,
        answeredHere: false,
        view: leftoverView(task, kept, context, onScreen(answers, LEFTOVER_ANSWERS).delivery),
      };
    }),
  ];

  function outcomeCards(attempt: TaskAttempt): readonly LocalTaskCard[] {
    const revision = task.revisions.find(({ attemptId }) => attemptId === attempt.id);
    if (revision) {
      const key = reviewKey(task, revision.number);
      const screen = onScreen(key, REVIEW_ANSWERS);
      const open = revision.review === "open";
      // What was settled while nobody looked is history once the Task is over, but not where its result is.
      if (!open && finished && !screen.wasOpen && !resultPlace(task, revision)) return [];
      const captured = attempt.evidence?.changes;
      return [
        {
          kind: "review",
          key,
          task,
          open,
          answeredHere: screen.answeredHere !== undefined,
          view: reviewView(task, revision, context, screen),
          ...(captured?.kind === "captured" && {
            changes: {
              taskId: task.id,
              attemptId: attempt.id,
              revision: revision.number,
              captured,
            },
          }),
          ...(attempt.evidence?.preview && {
            preview: { attemptId: attempt.id, preview: attempt.evidence.preview },
          }),
          ...terminalOf(attempt),
        },
      ];
    }
    const key = failureKey(task, attempt.id);
    const screen = onScreen(key, FAILURE_ANSWERS);
    const open = isOpenFailure(task, attempt.id);
    if (!open && !screen.wasOpen) return [];
    return [
      {
        kind: "failure",
        key,
        task,
        open,
        answeredHere: screen.answeredHere !== undefined,
        attemptId: attempt.id,
        view: failedQuestionView(task, attempt, context, screen),
        ...terminalOf(attempt),
      },
    ];
  }
}

function answersCard(
  task: LocalTask,
  attempt: TaskAttempt,
  { now }: LocalTaskViewContext,
  onScreen: ReadScreen,
): readonly LocalTaskCard[] {
  const answers = task.agentRequests
    .filter(({ answeredByBot, attemptId }) => answeredByBot && attemptId === attempt.id)
    .map((request) => {
      const { delivery } = onScreen(correctionKey(task, request.id), CORRECTIONS);
      return delegatedAnswerView(task, request, now, delivery);
    });
  if (answers.length === 0) return [];
  return [
    {
      kind: "answers",
      key: `${task.id}:answers:${attempt.id}`,
      task,
      open: false,
      answeredHere: false,
      view: { answers },
      ...terminalOf(attempt),
    },
  ];
}

function requestCards(
  task: LocalTask,
  attempt: TaskAttempt,
  context: LocalTaskViewContext,
  onScreen: ReadScreen,
  seen: SeenRequests,
): readonly LocalTaskCard[] {
  const prefix = requestKey(task, "");
  const ofAttempt = [...seen].filter(
    ([key, { attemptId }]) => key.startsWith(prefix) && attemptId === attempt.id,
  );
  return ofAttempt
    .toSorted(([, a], [, b]) => a.askedAt - b.askedAt)
    .map(([key, request]) => {
      const screen = onScreen(key, REQUEST_ANSWERS);
      const reply = screen.sent && replyOf(screen.sent.answer);
      const card: LocalTaskCard = {
        kind: "request",
        key,
        task,
        requestId: request.id,
        open: isOpenRequest(task, request.id),
        answeredHere: reply !== undefined,
        view: agentRequestView(task, request, context, {
          ...screen,
          ...(screen.sent && reply && { replied: { reply, at: screen.sent.at } }),
        }),
      };
      return Object.assign(card, terminalOf(attempt));
    });
}

function replyOf(answer: LocalTaskAnswer): AgentRequestReply | undefined {
  return answer.kind === "answer" || answer.kind === "approve" || answer.kind === "decline"
    ? answer
    : undefined;
}

function terminalOf({ botTerminal, lentTerminal }: TaskAttempt): {
  readonly terminal?: CoreTerminalRef;
} {
  const terminal = lentTerminal ?? botTerminal;
  return terminal ? { terminal } : {};
}
