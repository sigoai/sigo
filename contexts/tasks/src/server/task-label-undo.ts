import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";

import { TASK_LABEL_LIMIT, undoTaskLabelsInputSchema } from "../contract/task-labels.ts";
import type { TaskRow } from "../contract/tasks.ts";
import { resolveTaskLabels } from "../domain/task-labels.ts";
import { writeTaskLabelAssignments } from "./task-label-assignments.ts";
import { readTaskLabels, writeTaskLabelLifecycle } from "./task-label-records.ts";
import { planTaskLabelRestoreUndo } from "./task-label-restore-undo.ts";
import {
  completeTaskLabelUndo,
  planTaskLabelUndo,
  readTaskLabelUndoTargets,
} from "./task-label-writes.ts";
import { emitTask, placementForTask } from "./task-store-records.ts";
import { readStoredTask, toTaskRow } from "./task-store-schema.ts";

export function handleUndoTaskLabels(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): { tasks: TaskRow[] } {
  const parsed = undoTaskLabelsInputSchema.safeParse(raw);
  if (!parsed.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid label Undo.");
  const { operationId } = parsed.data;
  const targets = readTaskLabelUndoTargets(ctx, operationId);
  const labels = new Map(readTaskLabels(ctx.tx).map((label) => [label.id, label]));
  const archives = planTaskLabelRestoreUndo(ctx, operationId, labels);
  const plans = targets.map(({ taskId, scopes }) => {
    const row = readStoredTask(ctx.tx, taskId);
    if (!row || row.deleted_at !== null) {
      throw new WorkspaceStoreError("CONFLICT", "A Task is unavailable. Nothing was changed.");
    }
    const task = toTaskRow(row, ctx.workspaceKey, placementForTask(ctx.tx, row));
    const labelIds = planTaskLabelUndo(ctx, task, scopes, labels);
    if (resolveTaskLabels(labelIds, labels).length > TASK_LABEL_LIMIT) {
      throw new WorkspaceStoreError(
        "CONFLICT",
        `${task.identifier ?? task.title} would exceed ${String(TASK_LABEL_LIMIT)} labels. Nothing was changed.`,
      );
    }
    return { task, labelIds };
  });
  const tasks: TaskRow[] = [];
  for (const { task, labelIds } of plans) {
    const written = writeTaskLabelAssignments(ctx, task.id, task.labelIds, labelIds, labels);
    if (!written) {
      tasks.push(task);
      continue;
    }
    ctx.tx.run("UPDATE tasks SET updated_at = ? WHERE id = ?", ctx.now, task.id);
    const updated = { ...task, labelIds: written, updatedAt: ctx.now };
    emitTask(ctx, updated);
    tasks.push(updated);
  }
  for (const label of archives) writeTaskLabelLifecycle(ctx, label);
  completeTaskLabelUndo(ctx, operationId);
  return { tasks };
}
