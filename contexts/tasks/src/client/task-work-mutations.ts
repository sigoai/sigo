import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import {
  END_TASK_WORK_MUTATION,
  TASKS_COLLECTION,
  taskWorkResultSchema,
  type EndTaskWorkInput,
  type TaskRow,
  type TaskWork,
} from "../contract.ts";

/** Ends the work of an agent for the person whose work it is. It cannot be undone. */
export async function endTaskWorkOptimistically(
  session: WorkspaceSyncSession,
  taskId: string,
  work: TaskWork,
): Promise<TaskRow> {
  const now = Date.now();
  const payload: EndTaskWorkInput = {
    taskId,
    environmentId: work.environmentId,
    workId: work.id,
    outcome: "canceled",
  };
  const ack = await session.mutate({
    mutationId: uuidv7(now),
    type: END_TASK_WORK_MUTATION,
    payload,
    optimistic: [
      {
        collection: TASKS_COLLECTION,
        op: "patch",
        id: taskId,
        patch: { work: undefined, updatedAt: now },
      },
    ],
  });
  return taskWorkResultSchema.parse(ack.result).task;
}
