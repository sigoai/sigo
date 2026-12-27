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
  attemptWaits,
  eagerDiffPaths,
  reviewDiffView,
  type AttemptWait,
  type CardOnScreen,
  type DeliveryChange,
  type FilePatch,
  type LocalTask,
  type LocalTaskList,
  type LocalTaskViewContext,
  type ReadDeliveryChangeRequest,
  type ReviewDiffView,
  type TaskComputerView,
} from "../contract.ts";
import { BotReadOnlyError, botMutationPolicy, type BotActionTarget } from "./bot-actions.ts";
import { botMutationScope } from "./bot-cache.ts";
import { botQueryKeys } from "./bot-query-options.ts";
import {
  AnswerOutdatedError,
  answerProblem,
  sendDecision,
  type DecideLocalTask,
} from "./local-task-answers.ts";
import {
  answerKey,
  decisionOf,
  openKeys,
  sameAnswer,
  seeRequests,
  stillAsked,
  taskCards,
  type LocalTaskAnswer,
  type LocalTaskCard,
  type ReadScreen,
  type ReviewChangesRef,
  type SeenRequests,
} from "./local-task-cards.ts";

export interface LocalTaskReach {
  /** The computer answers, so its Tasks are read and followed. */
  readonly live: boolean;
  /** The computer cannot be reached. What was read stays. */
  readonly offline: boolean;
  readonly computer: TaskComputerView;
  readonly now: number;
}

export interface LocalTaskCards {
  /** The newest first, as Bot home lists them. Undefined until they are read here for the first time. */
  readonly tasks: readonly LocalTask[] | undefined;
  /** The oldest Task first, as the conversation reads. */
  readonly cards: readonly LocalTaskCard[];
  /** The agents that wait without needing anybody. */
  readonly waits: readonly AttemptWait[];
  readonly loading: boolean;
  /** The Tasks could not be read, so a card may be missing here. */
  readonly failed: boolean;
  readonly retry: () => void;
  /**
   * `card` is the one that the person answered. When it is not asked any more, nothing is sent. The card
   * shows whether it arrived. Sending the same answer again after a failure is safe.
   */
  readonly answer: (card: LocalTaskCard, answer: LocalTaskAnswer) => GivenAnswer | undefined;
  /** What became of an answer, also when its card is gone. */
  readonly outcomeOf: (given: GivenAnswer) => AnswerOutcome;
}

/** One press. The same answer sent again is another one. */
export type GivenAnswer = symbol;

export type AnswerOutcome =
  | { readonly state: "sending" | "arrived" }
  | { readonly state: "not_sent"; readonly reason: string };

interface SentDecision {
  readonly key: string;
  readonly operationId: string;
  readonly decision: DecideLocalTask;
  readonly outdated: boolean;
  readonly given: GivenAnswer;
}

function isSentDecision(variables: unknown): variables is SentDecision {
  return typeof variables === "object" && variables !== null && "operationId" in variables;
}

/** The one read of the Tasks of a Bot and of the terminals that it offers to look after. */
export function localTasksQueryOptions(
  target: BotActionTarget,
  botId: string,
): UseQueryOptions<LocalTaskList> {
  return {
    queryKey: botQueryKeys.localTasks(target.environmentKey, botId),
    queryFn: ({ signal }) => listLocalTasks(target.rpc, botId, signal),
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
    mutationFn({ decision, operationId, outdated }: SentDecision) {
      if (offline) throw new BotReadOnlyError();
      if (outdated) throw new AnswerOutdatedError();
      return sendDecision(target.rpc, decision, operationId, target.mutationSignal?.(25_000));
    },
    onSuccess(task) {
      if (!current()) return;
      client.setQueryData<LocalTaskList>(
        queryKey,
        (listed) =>
          listed && {
            ...listed,
            tasks: listed.tasks.map((shown) => (shown.id === task.id ? task : shown)),
          },
      );
    },
    // The Task may have changed since it was shown.
    onSettled: () => {
      if (current()) void client.invalidateQueries({ queryKey, exact: true });
    },
  });
  const sent = useMutationState({
    filters: { mutationKey: queryKey, exact: true },
    select: ({ state: { error, status, submittedAt, variables } }) =>
      isSentDecision(variables) ? { ...variables, error, status, submittedAt } : undefined,
  });
  const lastSent = (key: string) => sent.findLast((entry) => entry?.key === key);

  const tasks = query.data?.tasks ?? [];
  const [seenOpen, setSeenOpen] = useState<ReadonlySet<string>>(new Set());
  const [seenRequests, setSeenRequests] = useState<SeenRequests>(new Map());
  const requests = seeRequests(seenRequests, tasks);
  if (requests !== seenRequests) setSeenRequests(requests);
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
      ...(last?.status === "success" &&
        answer && {
          answeredHere: answer,
          sent: { answer: last.decision.answer, at: last.submittedAt },
        }),
    };
  };

  const cards = tasks.toReversed().flatMap((task) => taskCards(task, context, onScreen, requests));
  return {
    tasks: query.data?.tasks,
    cards,
    waits: live ? attemptWaits(tasks, now) : [],
    loading: live && query.isPending,
    failed: live && query.isError,
    retry: () => void query.refetch(),
    answer(card, answer) {
      const key = answerKey(card, answer);
      const decision = decisionOf(card, answer);
      if (!decision) return undefined;
      const last = lastSent(key);
      if (last?.status === "pending") return last.given;
      // It may have arrived although no reply did. The same ID makes sure that it counts once.
      const again =
        last?.status === "error" && sameAnswer(last.decision, decision) ? last : undefined;
      const given = Symbol(key);
      decide.mutate({
        key,
        decision,
        operationId: again?.operationId ?? newOperationId(),
        outdated: !stillAsked(card, cards),
        given,
      });
      return given;
    },
    outcomeOf(given) {
      const entry = sent.find((other) => other?.given === given);
      if (entry?.status === "error")
        return { state: "not_sent", reason: answerProblem(entry.error, computer) };
      return { state: entry?.status === "success" ? "arrived" : "sending" };
    },
  };
}

/** Why the Tasks of a Bot are not known here, and what can be done about it. */
export interface UnreadTasks {
  readonly text: string;
  readonly onRetry?: () => void;
}

/** Undefined once they were read here. They stay on the computer of the Bot (ADR-0104). */
export function unreadTasks(
  { failed, retry, tasks }: Pick<LocalTaskCards, "failed" | "retry" | "tasks">,
  offline: boolean,
  computer: string,
): UnreadTasks | undefined {
  if (tasks) return undefined;
  if (failed) return { text: "Could not read the Tasks.", onRetry: retry };
  return offline
    ? { text: `They are on ${computer}. Connect it to see them.` }
    : { text: "Reading the Tasks\u2026" };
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
  /** Shows the lines of a file that waits for it, also after a read that failed, or the rest of them. */
  readonly showFile: (path: string) => void;
}

/** The diff of one result. Small files are read at once, the others when the person asks. */
export function useReviewDiff(
  target: BotActionTarget,
  { taskId, attemptId, captured }: ReviewChangesRef,
): ReviewDiff {
  const [asked, setAsked] = useState<ReadonlySet<string>>(new Set());
  const [whole, setWhole] = useState<ReadonlySet<string>>(new Set());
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
    diff: reviewDiffView(captured, patches, whole),
    showFile(path) {
      const index = paths.indexOf(path);
      if (patches.get(path)?.state === "read") setWhole(new Set([...whole, path]));
      else if (index >= 0) void reads[index]?.refetch();
      else setAsked(new Set([...asked, path]));
    },
  };
}
