import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  TASK_UPDATE_MANY_LIMIT,
  undoTaskDispositionInputSchema,
  updateManyTasksInputSchema,
  type TaskBatchUpdateResult,
  type UpdateManyTasksInput,
} from "../contract/task-disposition.ts";
import { taskLabelOperationIdSchema, type SkippedTaskLabel } from "../contract/task-labels.ts";
import type { TaskStatusMoveNotice } from "../contract/tasks.ts";
import { isStatusCategoryClosed } from "../domain/statuses.ts";
import type { TaskLabelDiff } from "../domain/task-label-diff.ts";
import { readTaskLabelGroups, readTaskLabels } from "./task-label-records.ts";
import { handleCreateTaskLabel } from "./task-label-store.ts";
import { resolveTaskStatusForTaskWrite } from "./task-status-resolution.ts";
import { readOwnedStatusWrite } from "./task-status-writes.ts";
import { applyUndoableTaskBatch } from "./task-store-bulk.ts";
import { createBatchUpdater } from "./task-store-mutations.ts";
import { readStatusById, readStoredTask } from "./task-store-schema.ts";

const descendantIdSchema = z.object({ id: z.string() });

function assertCloseDescendants(
  ctx: WorkspaceMutationContext,
  input: UpdateManyTasksInput,
  parentOperation: NonNullable<UpdateManyTasksInput["closeDescendantsOf"]>,
): void {
  const parent = readStoredTask(ctx.tx, parentOperation.id);
  if (
    !parent ||
    parent.deleted_at !== null ||
    readOwnedStatusWrite(ctx, parent.id, parentOperation.operationId) === null
  ) {
    throw new WorkspaceStoreError("CONFLICT", "The parent Task changed. Its sub-tasks were kept.");
  }
  const parentStatus = readStatusById(ctx.tx, parent.status_id);
  const nextStatus =
    input.patch.statusId === undefined
      ? null
      : (resolveTaskStatusForTaskWrite(ctx, input.patch.statusId)?.status ?? null);
  if (
    Object.keys(input.patch).length !== 1 ||
    !parentStatus ||
    !nextStatus ||
    !isStatusCategoryClosed(nextStatus.category) ||
    parentStatus.category !== nextStatus.category
  ) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Choose a matching closed status.");
  }

  const openDescendants = new Set(
    ctx.tx
      .all(
        `WITH RECURSIVE descendants(id) AS (
           SELECT id FROM tasks WHERE parent_task_id = ? AND deleted_at IS NULL
           UNION
           SELECT child.id FROM tasks child JOIN descendants ON child.parent_task_id = descendants.id
           WHERE child.deleted_at IS NULL
         )
         SELECT task.id FROM tasks task JOIN descendants ON task.id = descendants.id
         JOIN task_statuses status ON status.id = task.status_id
         WHERE status.category NOT IN ('completed', 'canceled') AND task.id != ?
         LIMIT ?`,
        parent.id,
        parent.id,
        TASK_UPDATE_MANY_LIMIT + 1,
      )
      .map((row) => descendantIdSchema.parse(row).id),
  );
  if (openDescendants.size > TASK_UPDATE_MANY_LIMIT) throw taskBatchLimitError();
  if (
    input.ids.length !== openDescendants.size ||
    input.ids.some((id) => !openDescendants.has(id))
  ) {
    throw new WorkspaceStoreError(
      "CONFLICT",
      "The open sub-tasks changed. Their statuses were kept.",
    );
  }
}

function taskBatchLimitError() {
  return new WorkspaceStoreError(
    "INVALID_MUTATION",
    `You can update up to ${String(TASK_UPDATE_MANY_LIMIT)} Tasks at once.`,
  );
}

export function handleUpdateManyTasks(
  ctx: WorkspaceMutationContext,
  rawPayload: unknown,
): TaskBatchUpdateResult {
  const parsed = updateManyTasksInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    if (parsed.error.issues.some((issue) => issue.code === "too_big" && issue.path[0] === "ids")) {
      throw taskBatchLimitError();
    }
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid batch Task update.");
  }
  const input = parsed.data;
  if (new Set(input.ids).size !== input.ids.length) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Each Task can appear only once.");
  }
  if (
    input.labelEdits ||
    input.createLabels ||
    (input.undoable && (input.patch.addLabelIds || input.patch.removeLabelIds))
  ) {
    return applyUndoableLabelBatch(ctx, input);
  }
  if (input.undoable) return applyUndoableTaskBatch(ctx, input);
  if (input.closeDescendantsOf) assertCloseDescendants(ctx, input, input.closeDescendantsOf);
  const labelPlan =
    input.patch.addLabelIds?.length || input.patch.removeLabelIds?.length
      ? readBatchLabelPlan(ctx, [input.patch])
      : undefined;
  const skippedLabels: SkippedTaskLabel[] = [];
  const statusMoves: TaskStatusMoveNotice[] = [];
  const update = createBatchUpdater(ctx);
  const tasks = input.ids.map((id) =>
    update({ ...input.patch, id }, { batch: labelPlan, skippedLabels, statusMoves }),
  );
  return {
    tasks,
    ...(skippedLabels.length && { skippedLabels }),
    ...(statusMoves.length && { statusMoves }),
  };
}

function readBatchLabelPlan(ctx: WorkspaceMutationContext, edits: readonly TaskLabelDiff[]) {
  return {
    edits,
    labels: new Map(readTaskLabels(ctx.tx).map((label) => [label.id, label])),
    groups: new Map(readTaskLabelGroups(ctx.tx).map((group) => [group.id, group])),
  };
}

function applyUndoableLabelBatch(
  ctx: WorkspaceMutationContext,
  input: UpdateManyTasksInput,
): TaskBatchUpdateResult {
  const { addLabelIds, removeLabelIds, ...otherFields } = input.patch;
  const operation = taskLabelOperationIdSchema.safeParse(ctx.mutationId);
  if (
    !input.undoable ||
    Object.keys(otherFields).length > 0 ||
    input.closeDescendantsOf ||
    !operation.success
  ) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid undoable label update.");
  }
  const edits = [...(input.labelEdits ?? []), { addLabelIds, removeLabelIds }];
  if (edits.every((edit) => !edit.addLabelIds?.length && !edit.removeLabelIds?.length)) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Choose labels to change.");
  }
  for (const label of input.createLabels ?? []) handleCreateTaskLabel(ctx, label);
  const plan = readBatchLabelPlan(ctx, edits);
  const skippedLabels: SkippedTaskLabel[] = [];
  const labelChanges: NonNullable<TaskBatchUpdateResult["labelChanges"]> = [];
  const update = createBatchUpdater(ctx);
  const tasks = input.ids.map((id) =>
    update(
      { id, labelOperationId: operation.data },
      {
        batch: plan,
        skippedLabels,
        onLabelChanges: (changes) => labelChanges.push({ id, ...changes }),
      },
    ),
  );
  return { tasks, labelChanges, ...(skippedLabels.length && { skippedLabels }) };
}

export function handleUndoTaskDisposition(
  ctx: WorkspaceMutationContext,
  rawPayload: unknown,
): TaskBatchUpdateResult {
  const parsed = undoTaskDispositionInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid status Undo.");
  }
  const { parent, descendants } = parsed.data;
  const targets = [
    parent,
    ...(descendants
      ? descendants.ids.map((id) => ({ id, operationId: descendants.operationId }))
      : []),
  ];
  if (new Set(targets.map(({ id }) => id)).size !== targets.length) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Each Task can appear only once.");
  }
  const statusMoves: TaskStatusMoveNotice[] = [];
  const update = createBatchUpdater(ctx);
  const patches = targets.map(({ id, operationId }) => {
    const task = readStoredTask(ctx.tx, id);
    const statusId = readOwnedStatusWrite(ctx, id, operationId);
    if (!task || task.deleted_at !== null || statusId === null) {
      throw new WorkspaceStoreError(
        "CONFLICT",
        "A Task's status has changed or the Task is unavailable. The group was kept.",
      );
    }
    return { id, statusId };
  });
  return {
    tasks: patches.map((patch) => update(patch, { statusMoves })),
    ...(statusMoves.length && { statusMoves }),
  };
}
