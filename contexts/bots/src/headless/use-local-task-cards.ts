import { DaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import {
  useMutation,
  useMutationState,
  useQueries,
  useQuery,
  useQueryClient,
  type UseQueryOptions,
} from "@tanstack/react-query";
import { useState } from "react";

import { listLocalTasks, readDeliveryChange } from "../client.ts";
import {
  eagerDiffPaths,
  failedQuestionView,
  holdsResult,
  isOpenFailure,
  leftoverView,
  reviewDiffView,
  reviewView,
  type CapturedChanges,
  type CardOnScreen,
  type CoreTerminalRef,
  type DeliveryChange,
  type FailedQuestionView,
  type FailureAnswer,
  type FilePatch,
  type KeptWorktree,
  type LeftoverAnswer,
  type LeftoverChangesView,
  type LocalTask,
  type LocalTaskViewContext,
  type ReadDeliveryChangeRequest,
  type ReviewAnswer,
  type ReviewDiffView,
  type ReviewView,
  type TaskAttempt,
  type TaskComputerView,
} from "../contract.ts";
import { BotReadOnlyError, botMutationPolicy, type BotActionTarget } from "./bot-actions.ts";
import { botMutationScope } from "./bot-cache.ts";
import { botQueryKeys } from "./bot-query-options.ts";
import { answerProblem, sendDecision, type DecideLocalTask } from "./local-task-answers.ts";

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
    }
  | { readonly kind: "failure"; readonly view: FailedQuestionView; readonly attemptId: string }
  | { readonly kind: "leftover"; readonly view: LeftoverChangesView; readonly kept: KeptWorktree }
);

/** The files that Sigo captured of one result. */
export interface ReviewChangesRef {
  readonly taskId: string;
  readonly attemptId: string;
  readonly revision: number;
  readonly captured: CapturedChanges;
}

export interface LocalTaskReach {
  /** The computer answers, so its Tasks are read and followed. */
  readonly live: boolean;
  /** The computer cannot be reached. What was read stays. */
  readonly offline: boolean;
  readonly computer: TaskComputerView;
  readonly now: number;
}

export interface LocalTaskCards {
  /** The oldest Task first, as the conversation reads. */
  readonly cards: readonly LocalTaskCard[];
  readonly loading: boolean;
  /** The Tasks could not be read, so a card may be missing here. */
  readonly failed: boolean;
  readonly retry: () => void;
  /** The card shows whether it arrived. Sending the same answer again after a failure is safe. */
  readonly answer: (card: LocalTaskCard, answer: LocalTaskAnswer) => void;
}

export type LocalTaskAnswer = ReviewAnswer | FailureAnswer | LeftoverAnswer;

interface SentDecision {
  readonly key: string;
  readonly operationId: string;
  readonly decision: DecideLocalTask;
}

function isSentDecision(variables: unknown): variables is SentDecision {
  return typeof variables === "object" && variables !== null && "operationId" in variables;
}

/** `answers` are the ones that this kind of card can send. */
type ReadScreen = <Answer extends string>(
  key: string,
  answers: readonly Answer[],
) => CardOnScreen<Answer>;

const REVIEW_ANSWERS = ["accept", "request_changes"] as const;
const FAILURE_ANSWERS = ["restart", "tell", "cancel_task"] as const;
const LEFTOVER_ANSWERS = ["follow_up", "discard"] as const;

export function localTasksQueryOptions(
  target: BotActionTarget,
  botId: string,
): UseQueryOptions<readonly LocalTask[]> {
  return {
    queryKey: botQueryKeys.localTasks(target.environmentKey, botId),
    async queryFn({ signal }) {
      try {
        return await listLocalTasks(target.rpc, botId, signal);
      } catch (error) {
        // An older Sigo on the computer has no Local Tasks.
        if (error instanceof DaemonRpcError && error.status === StatusCode.UNIMPLEMENTED) return [];
        throw error;
      }
    },
  };
}

/** How long this device can say that it was the one that answered. */
const ANSWERS_KEPT_MS = 60 * 60_000;

export function useLocalTaskCards(
  target: BotActionTarget,
  botId: string,
  { live, offline, computer, now }: LocalTaskReach,
  newOperationId: () => string,
): LocalTaskCards {
  const client = useQueryClient();
  const { environmentKey } = target;
  const queryKey = botQueryKeys.localTasks(environmentKey, botId);
  const current = botMutationScope(client, environmentKey);
  const query = useQuery({ ...localTasksQueryOptions(target, botId), enabled: live });
  const decide = useMutation({
    ...botMutationPolicy,
    mutationKey: queryKey,
    gcTime: ANSWERS_KEPT_MS,
    mutationFn({ decision, operationId }: SentDecision) {
      if (offline) throw new BotReadOnlyError();
      return sendDecision(target.rpc, decision, operationId, target.mutationSignal?.(25_000));
    },
    onSuccess(task) {
      if (!current()) return;
      client.setQueryData<readonly LocalTask[]>(queryKey, (tasks) =>
        tasks?.map((shown) => (shown.id === task.id ? task : shown)),
      );
    },
    // The Task may have changed since it was shown.
    onSettled: () => {
      if (current()) void client.invalidateQueries({ queryKey, exact: true });
    },
  });
  const sent = useMutationState({
    filters: { mutationKey: queryKey, exact: true },
    select: ({ state: { error, status, variables } }) =>
      isSentDecision(variables) ? { ...variables, error, status } : undefined,
  });
  const lastSent = (key: string) => sent.findLast((entry) => entry?.key === key);

  const tasks = query.data ?? [];
  const [seenOpen, setSeenOpen] = useState<ReadonlySet<string>>(new Set());
  const unseen = tasks.flatMap(openKeys).filter((key) => !seenOpen.has(key));
  if (unseen.length > 0) setSeenOpen(new Set([...seenOpen, ...unseen]));

  const context: LocalTaskViewContext = {
    now,
    computer,
    ...(offline && { offlineSince: query.dataUpdatedAt }),
  };
  const onScreen: ReadScreen = (key, answers) => {
    const last = lastSent(key);
    const answer = answers.find((kind) => kind === last?.decision.answer.kind);
    let delivery: CardOnScreen<(typeof answers)[number]>["delivery"] = { state: "idle" };
    if (last?.status === "pending" && answer) delivery = { state: "sending", answer };
    if (last?.status === "error")
      delivery = { state: "not_sent", reason: answerProblem(last.error, computer) };
    return {
      delivery,
      wasOpen: seenOpen.has(key),
      ...(last?.status === "success" && answer && { answeredHere: answer }),
    };
  };

  return {
    cards: tasks.toReversed().flatMap((task) => taskCards(task, context, onScreen)),
    loading: live && query.isPending,
    failed: live && query.isError,
    retry: () => void query.refetch(),
    answer(card, answer) {
      const { key } = card;
      const decision = decisionOf(card, answer);
      if (!decision) return;
      const last = lastSent(key);
      if (last?.status === "pending") return;
      // It may have arrived although no reply did. The same ID makes sure that it counts once.
      const again =
        last?.status === "error" && sameAnswer(last.decision, decision) ? last : undefined;
      decide.mutate({ key, decision, operationId: again?.operationId ?? newOperationId() });
    },
  };
}

/** Undefined when this kind of card has no such answer. */
function decisionOf(card: LocalTaskCard, answer: LocalTaskAnswer): DecideLocalTask | undefined {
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
    case "retry":
    case "use_another_model":
    case "dismiss":
      return undefined;
  }
}

const sameAnswer = (a: DecideLocalTask, b: DecideLocalTask) =>
  JSON.stringify(a.answer) === JSON.stringify(b.answer);

const reviewKey = (task: LocalTask, revision: number) => `${task.id}:r${revision}`;
const failureKey = (task: LocalTask, attemptId: string) => `${task.id}:${attemptId}`;

function openKeys(task: LocalTask): readonly string[] {
  return task.openDecisions.flatMap((open) => {
    if (open.kind === "review") return [reviewKey(task, open.revision)];
    if (open.kind === "failure") return [failureKey(task, open.attemptId)];
    // Questions and Guardrails of an agent come with SIGO-1325.
    return [];
  });
}

/** One Task in the order in which its cards came: results and failures, then what is left after Accept. */
function taskCards(
  task: LocalTask,
  context: LocalTaskViewContext,
  onScreen: ReadScreen,
): readonly LocalTaskCard[] {
  const finished = task.state === "done" || task.state === "canceled";
  return [
    ...task.attempts.flatMap((attempt): readonly LocalTaskCard[] => {
      const revision = task.revisions.find(({ attemptId }) => attemptId === attempt.id);
      if (revision) {
        const key = reviewKey(task, revision.number);
        const screen = onScreen(key, REVIEW_ANSWERS);
        const open = revision.review === "open";
        // What was settled while nobody looked is history once the Task is over, but not where its result is.
        if (!open && finished && !screen.wasOpen && !holdsResult(task, revision)) return [];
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
    }),
    ...task.keptWorktrees.map((kept): LocalTaskCard => {
      // Other content is another question, also for someone who was about to discard the old one.
      const key = `${task.id}:kept:${kept.attemptId}:${kept.discardToken ?? ""}`;
      return {
        kind: "leftover",
        key,
        task,
        kept,
        open: true,
        answeredHere: false,
        view: leftoverView(task, kept, context, onScreen(key, LEFTOVER_ANSWERS).delivery),
      };
    }),
  ];
}

function terminalOf({ botTerminal, lentTerminal }: TaskAttempt): {
  readonly terminal?: CoreTerminalRef;
} {
  const terminal = lentTerminal ?? botTerminal;
  return terminal ? { terminal } : {};
}

/** The change of one file never changes: a new result has a new Attempt. */
export function deliveryChangeQueryOptions(
  target: BotActionTarget,
  request: ReadDeliveryChangeRequest,
): UseQueryOptions<DeliveryChange> {
  return {
    queryKey: botQueryKeys.deliveryChange(target.environmentKey, request.attemptId, request.path),
    queryFn: ({ signal }) => readDeliveryChange(target.rpc, request, signal),
    staleTime: Infinity,
  };
}

export interface ReviewDiff {
  readonly diff: ReviewDiffView;
  /** Reads the lines of a file that waits for it, also after a read that failed. */
  readonly showFile: (path: string) => void;
}

/** The diff of one result. Small files are read at once, the others when the person asks. */
export function useReviewDiff(
  target: BotActionTarget,
  { taskId, attemptId, captured }: ReviewChangesRef,
): ReviewDiff {
  const [asked, setAsked] = useState<ReadonlySet<string>>(new Set());
  const paths = [...new Set([...eagerDiffPaths(captured), ...asked])];
  const reads = useQueries({
    queries: paths.map((path) => ({
      ...deliveryChangeQueryOptions(target, { taskId, attemptId, path }),
      retry: false,
    })),
  });
  const patches = new Map(
    reads.map((read, index): [string, FilePatch] => [
      paths[index] ?? "",
      read.data
        ? { state: "read", change: read.data }
        : { state: read.isError && !read.isFetching ? "failed" : "reading" },
    ]),
  );
  return {
    diff: reviewDiffView(captured, patches),
    showFile(path) {
      const index = paths.indexOf(path);
      if (index >= 0) void reads[index]?.refetch();
      else setAsked(new Set([...asked, path]));
    },
  };
}
