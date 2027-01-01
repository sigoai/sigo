import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import {
  DECIDE_TASK_DELIVERY_MUTATION,
  TASK_DELIVERIES_COLLECTION,
  TASK_DELIVERY_INCLUDES_LIMIT,
  TASKS_COLLECTION,
  findTaskStatusByRole,
  taskDeliveryResultSchema,
  type DecideTaskDeliveryInput,
  type TaskDeliveryDecision,
  type TaskDeliveryResult,
  type TaskDeliveryRow,
  type TaskRow,
  type TaskStatusRow,
} from "../contract.ts";

export type TaskReviewAnswer =
  | {
      readonly decision: "accepted";
      /** What the person saw below the Task and accepts with it. */
      readonly includes?: readonly Pick<TaskRow, "id" | "delivery">[] | undefined;
    }
  | { readonly decision: "changes_requested"; readonly feedback: string };

/**
 * Decides about the revision that the person read. It is shown at once and sent when the Service can be
 * reached. One that is no longer the newest by then comes back refused.
 */
export function decideTaskDeliveryOptimistically(
  session: WorkspaceSyncSession,
  {
    delivery: { id, taskId, revision },
    answer,
    actor,
    statuses,
    onQueued,
  }: {
    readonly delivery: Pick<TaskDeliveryRow, "id" | "taskId" | "revision">;
    readonly answer: TaskReviewAnswer;
    readonly actor: { readonly accountId: string; readonly name: string | null };
    readonly statuses: readonly TaskStatusRow[];
    /** The outbox has it, so the text of a request is safe without its field. */
    readonly onQueued?: (() => void) | undefined;
  },
): { readonly mutationId: string; readonly confirmed: Promise<TaskDeliveryResult> } {
  const now = Date.now();
  const mutationId = uuidv7(now);
  const included = (answer.decision === "accepted" ? (answer.includes ?? []) : [])
    .flatMap(({ id: below, delivery }) =>
      delivery ? [{ taskId: below, revision: delivery.revision }] : [],
    )
    .slice(0, TASK_DELIVERY_INCLUDES_LIMIT);
  const payload: DecideTaskDeliveryInput =
    answer.decision === "accepted"
      ? {
          taskId,
          revision,
          decision: "accepted",
          ...(included.length > 0 && { includes: included }),
        }
      : { taskId, revision, ...answer };
  const by = { ...actor, at: now };
  const decision: TaskDeliveryDecision =
    answer.decision === "accepted"
      ? { kind: "accepted", ...by }
      : { kind: "changes_requested", ...by, feedback: answer.feedback };
  const status = findTaskStatusByRole(statuses, answer.decision);
  const confirmed = session
    .mutate({
      mutationId,
      onQueued,
      type: DECIDE_TASK_DELIVERY_MUTATION,
      payload,
      optimistic: [
        ...[{ taskId, revision }, ...included].map((decided) => ({
          collection: TASKS_COLLECTION,
          op: "patch" as const,
          id: decided.taskId,
          patch: {
            delivery: { revision: decided.revision, state: answer.decision },
            ...(status && { statusId: status.id }),
            // Closing a Task ends the work on it.
            ...(answer.decision === "accepted" && { work: undefined }),
            updatedAt: now,
          },
        })),
        { collection: TASK_DELIVERIES_COLLECTION, op: "patch", id, patch: { decision } },
      ],
    })
    .then((ack) => taskDeliveryResultSchema.parse(ack.result));
  return { mutationId, confirmed };
}
