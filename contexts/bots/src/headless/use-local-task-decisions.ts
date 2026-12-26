import { DaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryOptions,
} from "@tanstack/react-query";

import {
  acceptDelivery,
  answerTaskFailure,
  listLocalTasks,
  readDeliveryChange,
  requestDeliveryChanges,
} from "../client.ts";
import type {
  DeliveryChange,
  DeliveryEvidence,
  LocalTask,
  ReadDeliveryChangeRequest,
  TaskAttempt,
  TaskDeliveryRevision,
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
);

/** The open reviews and failures, oldest Task first, as the conversation reads. */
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
      // Questions and Guardrails of an agent come with SIGO-1325.
      return [];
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

/** `feedback` asks for changes to a result. `text` is what the owner tells the Bot about a failure. */
export type DecideLocalTask =
  | {
      readonly decision: Extract<LocalTaskDecision, { kind: "review" }>;
      readonly feedback?: string;
    }
  | { readonly decision: Extract<LocalTaskDecision, { kind: "failure" }>; readonly text: string };

export interface LocalTaskDecisions {
  readonly decisions: readonly LocalTaskDecision[];
  /** The Tasks could not be read, so a decision may be missing here. */
  readonly failed: boolean;
  readonly retry: () => void;
  readonly change: (request: ReadDeliveryChangeRequest) => UseQueryOptions<DeliveryChange>;
  /** Accepts the shown revision or asks for changes to it, or answers the shown failure. */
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
      const { decision } = input;
      const request = { taskId: decision.task.id, operationId: operationId() };
      const signal = mutationSignal?.(25_000);
      if ("text" in input) {
        const { attempt } = input.decision;
        return answerTaskFailure(
          rpc,
          { ...request, attemptId: attempt.id, text: input.text },
          signal,
        );
      }
      const review = { ...request, revision: input.decision.revision.number };
      return input.feedback === undefined
        ? acceptDelivery(rpc, review, signal)
        : requestDeliveryChanges(rpc, { ...review, feedback: input.feedback }, signal);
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
    failed: live && query.isError,
    retry: () => void query.refetch(),
    change: (request) => deliveryChangeQueryOptions(target, request),
    decide,
  };
}
