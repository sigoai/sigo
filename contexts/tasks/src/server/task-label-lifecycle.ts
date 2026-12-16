import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  TASK_LABEL_RESTORE_WINDOW_MS,
  restoreTaskLabelInputSchema,
  taskLabelLifecycleInputSchema,
  undoTaskLabelLifecycleInputSchema,
  type TaskLabelLifecycleResult,
} from "../contract/task-label-lifecycle.ts";
import {
  WORKSPACE_TASK_LABEL_LIMIT,
  WORKSPACE_TASK_LABEL_LIMIT_MESSAGE,
  isCanonicalTaskLabel,
  type TaskLabelChanges,
  type TaskLabelRow,
} from "../contract/task-labels.ts";
import { taskLabelNameKey } from "../domain/task-labels.ts";
import { readTaskLabels, writeTaskLabelLifecycle } from "./task-label-records.ts";
import { recordTaskLabelRestore } from "./task-label-restore-undo.ts";
import { applyTaskUpdate } from "./task-store-mutations.ts";

function readLabel(labels: readonly TaskLabelRow[], id: string): TaskLabelRow {
  const label = labels.find((row) => row.id === id);
  if (!label || label.mergedIntoId !== null) {
    throw new WorkspaceStoreError("NOT_FOUND", "This label no longer exists.");
  }
  return label;
}

function parseInput<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid label lifecycle input.");
  }
  return parsed.data;
}

export function handleArchiveTaskLabel(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): TaskLabelLifecycleResult {
  const { id } = parseInput(taskLabelLifecycleInputSchema, raw);
  const label = readLabel(readTaskLabels(ctx.tx), id);
  if (label.deletedAt !== null || label.archivedAt !== null) {
    throw new WorkspaceStoreError("CONFLICT", "This label is no longer active.");
  }
  return { label: writeTaskLabelLifecycle(ctx, { ...label, archivedAt: ctx.now }, true) };
}

const taskCountSchema = z.object({ taskCount: z.number().int().nonnegative() });

export function handleDeleteTaskLabel(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): TaskLabelLifecycleResult {
  const { id } = parseInput(taskLabelLifecycleInputSchema, raw);
  const label = readLabel(readTaskLabels(ctx.tx), id);
  if (label.deletedAt !== null) {
    throw new WorkspaceStoreError("CONFLICT", "This label was already deleted.");
  }
  const { taskCount } = taskCountSchema.parse(
    ctx.tx.get(
      `WITH RECURSIVE effective_labels(id) AS (
         VALUES (?)
         UNION
         SELECT label.id FROM task_labels label
         JOIN effective_labels parent ON label.merged_into_id = parent.id
         WHERE label.deleted_at IS NULL
       )
       SELECT COUNT(DISTINCT tasks.id) AS taskCount FROM effective_labels
       JOIN task_label_assignments assignment ON assignment.label_id = effective_labels.id
       JOIN tasks ON tasks.id = assignment.task_id
       WHERE tasks.deleted_at IS NULL`,
      id,
    ),
  );
  return { label: writeTaskLabelLifecycle(ctx, { ...label, deletedAt: ctx.now }, true), taskCount };
}

function restoreDeleted(
  ctx: WorkspaceMutationContext,
  label: TaskLabelRow,
  labels: readonly TaskLabelRow[],
  name: string,
  undo: boolean,
): TaskLabelRow {
  if (label.deletedAt === null || ctx.now >= label.deletedAt + TASK_LABEL_RESTORE_WINDOW_MS) {
    throw new WorkspaceStoreError("CONFLICT", "The 30-day restore period has expired.");
  }
  const active = labels.filter(isCanonicalTaskLabel);
  const nameKey = taskLabelNameKey(name);
  if (active.some((row) => row.nameKey === nameKey)) {
    throw new WorkspaceStoreError(
      "CONFLICT",
      undo
        ? `Another label is named ${name} now. Nothing was changed.`
        : `Another label is named ${name} now. Restore this one under a new name.`,
      { nameConflict: true },
    );
  }
  if (active.length >= WORKSPACE_TASK_LABEL_LIMIT) {
    throw new WorkspaceStoreError("CONFLICT", WORKSPACE_TASK_LABEL_LIMIT_MESSAGE);
  }
  return writeTaskLabelLifecycle(ctx, { ...label, name, nameKey, deletedAt: null });
}

export function handleRestoreTaskLabel(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): TaskLabelLifecycleResult {
  const { id, name, taskId, labelOperationId } = parseInput(restoreTaskLabelInputSchema, raw);
  const labels = readTaskLabels(ctx.tx);
  const label = readLabel(labels, id);
  if (label.deletedAt !== null) {
    if (taskId !== undefined) {
      throw new WorkspaceStoreError("CONFLICT", "This label was deleted.");
    }
    return { label: restoreDeleted(ctx, label, labels, name ?? label.name, false) };
  }
  if (label.archivedAt === null && taskId === undefined) {
    throw new WorkspaceStoreError("CONFLICT", "This label was already restored.");
  }
  let labelChanges: TaskLabelChanges | undefined;
  const restored =
    label.archivedAt === null
      ? label
      : writeTaskLabelLifecycle(ctx, { ...label, archivedAt: null });
  const restoredFromArchivedAt =
    taskId && labelOperationId && label.archivedAt !== null ? label.archivedAt : undefined;
  if (taskId !== undefined) {
    applyTaskUpdate(
      ctx,
      { id: taskId, addLabelIds: [id], labelOperationId },
      {
        ...(restoredFromArchivedAt !== undefined && { guardLabelId: id }),
        onLabelChanges: (changes) => {
          labelChanges = changes;
        },
      },
    );
  }
  if (labelOperationId && restoredFromArchivedAt !== undefined) {
    recordTaskLabelRestore(ctx, labelOperationId, id, restoredFromArchivedAt);
  }
  return {
    label: restored,
    ...(labelOperationId && labelChanges && { labelChanges }),
    ...(restoredFromArchivedAt !== undefined && { restoredFromArchivedAt }),
  };
}

export function handleUndoTaskLabelLifecycle(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): TaskLabelLifecycleResult {
  const { id, operationId } = parseInput(undoTaskLabelLifecycleInputSchema, raw);
  const labels = readTaskLabels(ctx.tx);
  const label = readLabel(labels, id);
  const receipt = ctx.tx.get(
    "SELECT id FROM task_labels WHERE id = ? AND lifecycle_operation_id = ? AND lifecycle_actor_id = ?",
    id,
    operationId,
    ctx.actorAccountId,
  );
  if (!receipt || (label.deletedAt === null && label.archivedAt === null)) {
    throw new WorkspaceStoreError("CONFLICT", "The label has changed. Nothing was changed.");
  }
  return {
    label:
      label.deletedAt !== null
        ? restoreDeleted(ctx, label, labels, label.name, true)
        : writeTaskLabelLifecycle(ctx, { ...label, archivedAt: null }),
  };
}
