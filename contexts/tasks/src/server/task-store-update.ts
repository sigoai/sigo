import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";

import {
  updateTaskInputSchema,
  type SkippedTaskLabel,
  type TaskLabelChanges,
  type TaskStatusMoveNotice,
  type UpdateTaskResult,
} from "../contract.ts";
import { handleMoveTask } from "./task-store-move.ts";
import { applyTaskUpdate } from "./task-store-mutations.ts";
import { placementForTask } from "./task-store-records.ts";
import { readStoredTask, toTaskRow } from "./task-store-schema.ts";

/** `tasks.update`, which can also give a Task another parent. */
export function handleUpdateTask(
  ctx: WorkspaceMutationContext,
  rawPayload: unknown,
): UpdateTaskResult {
  const parsed = updateTaskInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid update task input.");
  }
  let labelChanges: TaskLabelChanges | undefined;
  const skippedLabels: SkippedTaskLabel[] = [];
  const statusMoves: TaskStatusMoveNotice[] = [];
  const { parentTaskId, ...fields } = parsed.data;
  if (parentTaskId !== undefined) {
    handleMoveTask(ctx, { ids: [fields.id], parentTaskId, keepPositionInParent: true });
    if (Object.keys(fields).length === 1) {
      const moved = readStoredTask(ctx.tx, fields.id);
      if (!moved) throw new WorkspaceStoreError("NOT_FOUND", "Task not found.");
      return { task: toTaskRow(moved, ctx.workspaceKey, placementForTask(ctx.tx, moved)) };
    }
  }
  const task = applyTaskUpdate(ctx, fields, {
    ...(parsed.data.labelOperationId && {
      onLabelChanges: (changes) => {
        labelChanges = changes;
      },
    }),
    skippedLabels,
    statusMoves,
  });
  return {
    task,
    ...(labelChanges && { labelChanges }),
    ...(skippedLabels.length && { skippedLabels }),
    ...(statusMoves.length && { statusMoves }),
  };
}
