import {
  optimisticProjectAutoStart,
  type WorkspaceOptimisticOp,
  type WorkspaceSyncSession,
} from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import { moveTaskResultSchema, TASKS_COLLECTION, type MoveTaskResult } from "../contract.ts";
import {
  MOVE_TASK_BOARD_MUTATION,
  taskBoardMoveInputSchema,
  taskBoardMoveResultSchema,
  type TaskBoardMoveInput,
  type TaskBoardMoveResult,
  type TaskBoardPosition,
} from "../contract/task-board-move.ts";
import {
  MANUAL_ORDER_TASKS_MUTATION,
  manualTaskOrderInputSchema,
  type ManualTaskOrderInput,
  type ManualPosition,
} from "../contract/task-manual-order.ts";
import { resolveTaskStatus } from "../domain/statuses.ts";
import { taskStatusesCollectionDescriptor, tasksCollectionDescriptor } from "./task-collections.ts";

export function moveManualTaskOrderOptimistically(
  session: WorkspaceSyncSession,
  input: ManualTaskOrderInput,
  undoPositions: readonly ManualPosition[] = [],
): { readonly mutationId: string; readonly confirmed: Promise<MoveTaskResult> } {
  const mutationId = uuidv7();
  const positions = "positions" in input ? input.positions : undoPositions;
  const confirmed = session
    .mutate({
      mutationId,
      type: MANUAL_ORDER_TASKS_MUTATION,
      payload: manualTaskOrderInputSchema.parse(input),
      optimistic: positions.map(({ id, manualOrderKey }) => ({
        collection: TASKS_COLLECTION,
        op: "patch",
        id,
        patch: { manualOrderKey },
      })),
    })
    .then((ack) => moveTaskResultSchema.parse(ack.result));
  return { mutationId, confirmed };
}

export function moveTaskBoardOptimistically(
  session: WorkspaceSyncSession,
  input: TaskBoardMoveInput,
  undoPositions: readonly TaskBoardPosition[] = [],
): { readonly mutationId: string; readonly confirmed: Promise<TaskBoardMoveResult> } {
  const mutationId = uuidv7();
  const positions = "positions" in input ? input.positions : undoPositions;
  const tasks = session.getCollection(tasksCollectionDescriptor);
  const statuses = new Map(
    session
      .getCollection(taskStatusesCollectionDescriptor)
      .list()
      .map((status) => [status.id, status]),
  );
  const now = Date.now();
  const optimistic: WorkspaceOptimisticOp[] = [];
  for (const { id, ...position } of positions) {
    const current = tasks.get(id);
    if (!current) continue;
    const startsTask =
      position.statusId !== undefined &&
      resolveTaskStatus(position.statusId, statuses)?.category === "started" &&
      resolveTaskStatus(current.statusId, statuses)?.category !== "started";
    optimistic.push({
      collection: TASKS_COLLECTION,
      op: "patch",
      id,
      patch: { ...position, ...(position.statusId !== undefined && { updatedAt: now }) },
    });
    if (startsTask) optimistic.push(...optimisticProjectAutoStart(session, current.projectId, now));
  }
  const confirmed = session
    .mutate({
      mutationId,
      type: MOVE_TASK_BOARD_MUTATION,
      payload: taskBoardMoveInputSchema.parse(input),
      optimistic,
    })
    .then((ack) => taskBoardMoveResultSchema.parse(ack.result));
  return { mutationId, confirmed };
}
