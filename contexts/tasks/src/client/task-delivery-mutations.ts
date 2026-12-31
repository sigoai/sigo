import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import {
  DECIDE_TASK_DELIVERY_MUTATION,
  TASK_DELIVERIES_COLLECTION,
  TASKS_COLLECTION,
  findTaskStatusByRole,
  taskDeliveryResultSchema,
  type DecideTaskDeliveryInput,
  type TaskDeliveryDecision,
  type TaskDeliveryResult,
  type TaskDeliveryRow,
  type TaskStatusRow,
} from "../contract.ts";

export type TaskReviewAnswer =
  | { readonly decision: "accepted" }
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
  const payload: DecideTaskDeliveryInput = { taskId, revision, ...answer };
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
        {
          collection: TASKS_COLLECTION,
          op: "patch",
          id: taskId,
          patch: {
            delivery: { revision, state: answer.decision },
            ...(status && { statusId: status.id }),
            // Closing a Task ends the work on it.
            ...(answer.decision === "accepted" && { work: undefined }),
            updatedAt: now,
          },
        },
        { collection: TASK_DELIVERIES_COLLECTION, op: "patch", id, patch: { decision } },
      ],
    })
    .then((ack) => taskDeliveryResultSchema.parse(ack.result));
  return { mutationId, confirmed };
}
