import { DaemonRpcError, StatusCode, type DaemonRpcClient } from "@sigo/daemon-protocol";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryOptions,
} from "@tanstack/react-query";

import {
  acceptDelivery,
  answerAgentRequest,
  answerTaskFailure,
  correctAgentAnswer,
  decideAgentGuardrail,
  listLocalTasks,
  readDeliveryChange,
  requestDeliveryChanges,
} from "../client.ts";
import {
  attemptWaits,
  type AgentRequest,
  type AgentRequestAnswer,
  type AttemptWait,
  type DeliveryChange,
  type DeliveryEvidence,
  type LocalTask,
  type ReadDeliveryChangeRequest,
  type TaskAttempt,
  type TaskDeliveryRevision,
} from "../contract.ts";
import { BotReadOnlyError, botMutationPolicy, type BotActionTarget } from "./bot-actions.ts";
import { botMutationScope } from "./bot-cache.ts";
import { botQueryKeys } from "./bot-query-options.ts";

/** What waits for the owner on a Local Task and can be decided in the conversation. */
export type LocalTaskDecision = { readonly key: string; readonly task: LocalTask } & (
  | {
      readonly kind: "review";
      readonly revision: TaskDeliveryRevision;
      readonly evidence?: DeliveryEvidence;
    }
  | { readonly kind: "failure"; readonly attempt: TaskAttempt }
  | { readonly kind: "question"; readonly request: AgentRequest }
  /** A permission that a Guardrail stopped. A question that it stopped is a `question`. */
  | { readonly kind: "guardrail"; readonly request: AgentRequest }
);

/** An answer that the Bot gave to an agent. */
export interface DelegatedAnswer {
  readonly key: string;
  readonly task: LocalTask;
  readonly request: AgentRequest;
  /** The agent still works in the terminal, so it can be told more. */
  readonly canCorrect: boolean;
}

/** The answers of the Bot on Tasks that are not over, oldest Task first. */
export function delegatedAnswers(tasks: readonly LocalTask[]): readonly DelegatedAnswer[] {
  return tasks
    .filter(({ state }) => state !== "done" && state !== "canceled")
    .toReversed()
    .flatMap((task) =>
      task.agentRequests
        .filter(({ answeredByBot }) => answeredByBot)
        .map((request) => ({
          key: `${task.id}:${request.id}`,
          task,
          request,
          canCorrect: task.attempts.some(
            ({ id, state }) =>
              id === request.attemptId && (state === "running" || state === "waiting_for_limit"),
          ),
        })),
    );
}

/** What waits for the owner, oldest Task first, as the conversation reads. */
export function localTaskDecisions(tasks: readonly LocalTask[]): readonly LocalTaskDecision[] {
  return tasks.toReversed().flatMap((task) =>
    task.openDecisions.flatMap((open): readonly LocalTaskDecision[] => {
      if (open.kind === "review") {
        const revision = task.revisions.find(({ number }) => number === open.revision);
        if (!revision) return [];
        const evidence = task.attempts.find(({ id }) => id === revision.attemptId)?.evidence;
        const key = `${task.id}:r${open.revision}`;
        return [{ kind: "review", key, task, revision, ...(evidence && { evidence }) }];
      }
      if (open.kind === "failure") {
        const attempt = task.attempts.find(({ id }) => id === open.attemptId);
        return attempt
          ? [{ kind: "failure", key: `${task.id}:${open.attemptId}`, task, attempt }]
          : [];
      }
      const request = task.agentRequests.find(({ id }) => id === open.requestId);
      if (!request) return [];
      const kind =
        open.kind === "guardrail" && request.kind !== "question" ? "guardrail" : "question";
      return [{ kind, key: `${task.id}:${request.id}`, task, request }];
    }),
  );
}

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

type DecisionOf<Kind extends LocalTaskDecision["kind"]> = Extract<
  LocalTaskDecision,
  { kind: Kind }
>;

/** What the owner does. The first `text` is for the Bot, and the one of a correction for the agent. */
export type DecideLocalTask =
  | { readonly action: "accept"; readonly decision: DecisionOf<"review"> }
  | {
      readonly action: "request_changes";
      readonly decision: DecisionOf<"review">;
      readonly feedback: string;
    }
  | { readonly action: "tell_bot"; readonly decision: DecisionOf<"failure">; readonly text: string }
  | {
      readonly action: "answer";
      readonly decision: DecisionOf<"question">;
      readonly answers: readonly AgentRequestAnswer[];
    }
  | {
      readonly action: "approve" | "decline";
      readonly decision: DecisionOf<"guardrail">;
    }
  | { readonly action: "correct"; readonly decision: DelegatedAnswer; readonly text: string };

function send(
  rpc: DaemonRpcClient,
  input: DecideLocalTask,
  operationId: string,
  signal: AbortSignal | undefined,
): Promise<LocalTask> {
  const request = { taskId: input.decision.task.id, operationId };
  switch (input.action) {
    case "accept":
      return acceptDelivery(rpc, { ...request, revision: input.decision.revision.number }, signal);
    case "request_changes":
      return requestDeliveryChanges(
        rpc,
        { ...request, revision: input.decision.revision.number, feedback: input.feedback },
        signal,
      );
    case "tell_bot":
      return answerTaskFailure(
        rpc,
        { ...request, attemptId: input.decision.attempt.id, text: input.text },
        signal,
      );
    case "answer":
      return answerAgentRequest(
        rpc,
        { ...request, requestId: input.decision.request.id, answers: input.answers },
        signal,
      );
    case "approve":
    case "decline":
      return decideAgentGuardrail(
        rpc,
        {
          ...request,
          requestId: input.decision.request.id,
          approve: input.action === "approve",
        },
        signal,
      );
    case "correct":
      return correctAgentAnswer(
        rpc,
        { ...request, requestId: input.decision.request.id, text: input.text },
        signal,
      );
  }
}

export interface LocalTaskDecisions {
  readonly decisions: readonly LocalTaskDecision[];
  readonly answered: readonly DelegatedAnswer[];
  readonly waits: readonly AttemptWait[];
  /** The Tasks could not be read, so a decision may be missing here. */
  readonly failed: boolean;
  readonly retry: () => void;
  readonly change: (request: ReadDeliveryChangeRequest) => UseQueryOptions<DeliveryChange>;
  readonly decide: UseMutationResult<LocalTask, Error, DecideLocalTask>;
}

export function useLocalTaskDecisions(
  target: BotActionTarget,
  botId: string,
  live: boolean,
  operationId: () => string,
): LocalTaskDecisions {
  const client = useQueryClient();
  const { rpc, environmentKey, mutationSignal } = target;
  const queryKey = botQueryKeys.localTasks(environmentKey, botId);
  const current = botMutationScope(client, environmentKey);
  const query = useQuery({ ...localTasksQueryOptions(target, botId), enabled: live });
  const decide = useMutation({
    ...botMutationPolicy,
    mutationKey: queryKey,
    mutationFn(input: DecideLocalTask) {
      if (!live) throw new BotReadOnlyError();
      return send(rpc, input, operationId(), mutationSignal?.(25_000));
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
  return {
    decisions: live ? localTaskDecisions(query.data ?? []) : [],
    answered: live ? delegatedAnswers(query.data ?? []) : [],
    waits: live ? attemptWaits(query.data ?? [], query.dataUpdatedAt) : [],
    failed: live && query.isError,
    retry: () => void query.refetch(),
    change: (request) => deliveryChangeQueryOptions(target, request),
    decide,
  };
}
