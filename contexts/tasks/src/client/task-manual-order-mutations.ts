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
  compareManualTaskOrder,
} from "../contract/task-manual-order.ts";
import { resolveTaskStatus } from "../domain/statuses.ts";
import { diffTaskLabelAssignments } from "../domain/task-label-diff.ts";
import { taskStatusesCollectionDescriptor, tasksCollectionDescriptor } from "./task-collections.ts";
import { optimisticTaskLabelDiff, previewTaskLabelIds } from "./task-label-mutations.ts";
import { optimisticProjectMoves } from "./task-mutations.ts";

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
      payload: manualTaskOrderInputSchema.parse(
        "positions" in input
          ? {
              positions: withManualOrderAnchors(
                input.positions,
                session.getCollection(tasksCollectionDescriptor).list(),
              ),
            }
          : input,
      ),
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

type BoardUndoPosition = TaskBoardPosition & { outcomeId?: string | null };

export function moveTaskBoardOptimistically(
  session: WorkspaceSyncSession,
  input: TaskBoardMoveInput,
  undoPositions: readonly BoardUndoPosition[] = [],
): { readonly mutationId: string; readonly confirmed: Promise<TaskBoardMoveResult> } {
  const mutationId = uuidv7();
  const positions: readonly BoardUndoPosition[] =
    "positions" in input ? input.positions : undoPositions;
  const tasks = session.getCollection(tasksCollectionDescriptor);
  const statuses = new Map(
    session
      .getCollection(taskStatusesCollectionDescriptor)
      .list()
      .map((status) => [status.id, status]),
  );
  const now = Date.now();
  const optimistic: WorkspaceOptimisticOp[] = [];
  for (const { id, addLabelIds, removeLabelIds, anchors: _anchors, ...position } of positions) {
    const current = tasks.get(id);
    if (!current) continue;
    const startsTask =
      position.statusId !== undefined &&
      resolveTaskStatus(position.statusId, statuses)?.category === "started" &&
      resolveTaskStatus(current.statusId, statuses)?.category !== "started";
    const changedProperty =
      Object.keys(position).some((key) => key !== "manualOrderKey") ||
      addLabelIds?.length ||
      removeLabelIds?.length;
    optimistic.push({
      collection: TASKS_COLLECTION,
      op: "patch",
      id,
      patch: {
        ...position,
        ...(position.projectId !== undefined &&
          position.projectId !== current.projectId && { outcomeId: position.outcomeId ?? null }),
        ...(changedProperty && { updatedAt: now }),
      },
    });
    if ("undoOperationId" in input) {
      if (addLabelIds?.length || removeLabelIds?.length)
        optimistic.push({
          collection: TASKS_COLLECTION,
          op: "set",
          id,
          field: "labelIds",
          add: addLabelIds ?? [],
          remove: removeLabelIds ?? [],
        });
    } else
      optimistic.push(
        ...optimisticTaskLabelDiff(session, current, { addLabelIds, removeLabelIds }),
      );
    if (position.projectId !== undefined && position.projectId !== current.projectId)
      optimistic.push(
        ...optimisticProjectMoves(tasks.list(), id, position.projectId, position.outcomeId ?? null),
      );
    if (startsTask)
      optimistic.push(
        ...optimisticProjectAutoStart(
          session,
          position.projectId !== undefined ? position.projectId : current.projectId,
          now,
        ),
      );
  }
  const confirmed = session
    .mutate({
      mutationId,
      type: MOVE_TASK_BOARD_MUTATION,
      payload: taskBoardMoveInputSchema.parse(
        "positions" in input
          ? {
              positions: withManualOrderAnchors(input.positions, tasks.list()),
            }
          : input,
      ),
      optimistic,
    })
    .then((ack) => taskBoardMoveResultSchema.parse(ack.result));
  return { mutationId, confirmed };
}

/** Capture the actual shared-order interval, including neighbours outside the current view. */
function withManualOrderAnchors<T extends TaskBoardPosition>(
  positions: readonly T[],
  tasks: readonly ManualPosition[],
): T[] {
  const moved = new Set(positions.map(({ id }) => id));
  const remaining = tasks.filter(({ id }) => !moved.has(id)).toSorted(compareManualTaskOrder);
  return positions.map((position) => {
    if (position.manualOrderKey === undefined || position.anchors !== undefined) return position;
    const key = position.manualOrderKey;
    const before = remaining.findLast((task) => task.manualOrderKey < key);
    const after = remaining.find((task) => task.manualOrderKey > key);
    return {
      ...position,
      anchors: {
        ...(before && { before: { id: before.id, manualOrderKey: before.manualOrderKey } }),
        ...(after && { after: { id: after.id, manualOrderKey: after.manualOrderKey } }),
      },
    };
  });
}

/** Capture only the fields changed by this move, including the raw label assignment delta. */
export function inverseTaskBoardPositions(
  session: WorkspaceSyncSession,
  positions: readonly TaskBoardPosition[],
): BoardUndoPosition[] {
  const tasks = session.getCollection(tasksCollectionDescriptor);
  return positions.flatMap(
    ({
      id,
      manualOrderKey,
      statusId,
      priority,
      assignee,
      projectId,
      addLabelIds,
      removeLabelIds,
    }) => {
      const task = tasks.get(id);
      if (!task) return [];
      const { added, removed } = diffTaskLabelAssignments(
        task.labelIds,
        previewTaskLabelIds(session, task.labelIds, { addLabelIds, removeLabelIds }),
      );
      return [
        {
          id,
          ...(manualOrderKey !== undefined && { manualOrderKey: task.manualOrderKey }),
          ...(statusId !== undefined && { statusId: task.statusId }),
          ...(priority !== undefined && { priority: task.priority }),
          ...(assignee !== undefined && { assignee: task.assignee }),
          ...(projectId !== undefined && { projectId: task.projectId, outcomeId: task.outcomeId }),
          ...(removed.length > 0 && { addLabelIds: removed }),
          ...(added.length > 0 && { removeLabelIds: added }),
        },
      ];
    },
  );
}
