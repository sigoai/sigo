import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  mergeTaskLabelInputSchema,
  undoTaskLabelMergeInputSchema,
  type MergeTaskLabelResult,
} from "../contract/task-label-merge.ts";
import {
  TASK_LABELS_COLLECTION,
  WORKSPACE_TASK_LABEL_LIMIT,
  WORKSPACE_TASK_LABEL_LIMIT_MESSAGE,
  isCanonicalTaskLabel,
  type TaskLabelRow,
} from "../contract/task-labels.ts";
import { readTaskLabels } from "./task-label-records.ts";

function isActive(label: TaskLabelRow | undefined): label is TaskLabelRow {
  return !!label && isCanonicalTaskLabel(label) && label.archivedAt === null;
}

function emitLabel(ctx: WorkspaceMutationContext, label: TaskLabelRow) {
  ctx.emitChange({
    collection: TASK_LABELS_COLLECTION,
    op: "upsert",
    entityId: label.id,
    payload: label,
  });
}

const taskCountSchema = z.object({ taskCount: z.number().int().nonnegative() });

export function handleMergeTaskLabel(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): MergeTaskLabelResult {
  const parsed = mergeTaskLabelInputSchema.safeParse(raw);
  if (!parsed.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid label merge.");
  const { sourceId, targetId } = parsed.data;
  const labels = readTaskLabels(ctx.tx);
  const source = labels.find(({ id }) => id === sourceId);
  const target = labels.find(({ id }) => id === targetId);
  if (sourceId === targetId || !isActive(source) || !isActive(target)) {
    throw new WorkspaceStoreError("CONFLICT", "Choose two different active labels to merge.");
  }

  ctx.tx.run(
    `UPDATE task_labels
     SET merged_into_id = ?, merge_operation_id = ?, merge_actor_id = ?, updated_by = ?, updated_at = ?
     WHERE id = ?`,
    target.id,
    ctx.mutationId,
    ctx.actorAccountId,
    ctx.actorAccountId,
    ctx.now,
    source.id,
  );
  const merged = {
    ...source,
    mergedIntoId: target.id,
    updatedBy: ctx.actorAccountId,
    updatedAt: ctx.now,
  };
  emitLabel(ctx, merged);
  const { taskCount } = taskCountSchema.parse(
    ctx.tx.get(
      `WITH RECURSIVE effective_labels(id) AS (
       VALUES (?)
       UNION ALL
       SELECT label.id FROM task_labels label
       JOIN effective_labels parent ON label.merged_into_id = parent.id
       WHERE label.deleted_at IS NULL
     )
     SELECT COUNT(DISTINCT tasks.id) AS taskCount FROM effective_labels
     JOIN task_label_assignments assignment ON assignment.label_id = effective_labels.id
     JOIN tasks ON tasks.id = assignment.task_id
     WHERE tasks.deleted_at IS NULL`,
      target.id,
    ),
  );
  return { source: merged, target, taskCount };
}

export function handleUndoTaskLabelMerge(ctx: WorkspaceMutationContext, raw: unknown): void {
  const parsed = undoTaskLabelMergeInputSchema.safeParse(raw);
  if (!parsed.success)
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid label merge Undo.");
  const { sourceId, operationId } = parsed.data;
  const labels = readTaskLabels(ctx.tx);
  const source = labels.find(({ id }) => id === sourceId);
  const receipt = ctx.tx.get(
    "SELECT id FROM task_labels WHERE id = ? AND merge_operation_id = ? AND merge_actor_id = ?",
    sourceId,
    operationId,
    ctx.actorAccountId,
  );
  if (!source?.mergedIntoId || !receipt || source.deletedAt !== null) {
    throw new WorkspaceStoreError("CONFLICT", "The label merge has changed. Nothing was changed.");
  }

  const canonical = labels.filter(isCanonicalTaskLabel);
  if (canonical.some(({ nameKey }) => nameKey === source.nameKey)) {
    throw new WorkspaceStoreError(
      "CONFLICT",
      `Another label is named ${source.name} now. Nothing was changed.`,
    );
  }
  if (canonical.length >= WORKSPACE_TASK_LABEL_LIMIT) {
    throw new WorkspaceStoreError("CONFLICT", WORKSPACE_TASK_LABEL_LIMIT_MESSAGE);
  }

  ctx.tx.run(
    `UPDATE task_labels
     SET merged_into_id = NULL, merge_operation_id = NULL, merge_actor_id = NULL, updated_by = ?, updated_at = ?
     WHERE id = ?`,
    ctx.actorAccountId,
    ctx.now,
    source.id,
  );
  emitLabel(ctx, {
    ...source,
    mergedIntoId: null,
    updatedBy: ctx.actorAccountId,
    updatedAt: ctx.now,
  });
}
