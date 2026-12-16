import type { SqliteExecutor } from "@sigo/sqlite-store";
import type { WorkspaceMutationContext } from "@sigo/workspaces/server";

import { taskLabelGroupRowSchema, type TaskLabelGroupRow } from "../contract/task-label-groups.ts";
import { TASK_LABEL_RESTORE_WINDOW_MS } from "../contract/task-label-lifecycle.ts";
import {
  TASK_LABELS_COLLECTION,
  taskLabelRowSchema,
  isCanonicalTaskLabel,
  type TaskLabelRow,
} from "../contract/task-labels.ts";

export function readTaskLabels(tx: SqliteExecutor): TaskLabelRow[] {
  return tx
    .all(
      `SELECT id, name, name_key AS nameKey, description, color, group_id AS groupId,
              merged_into_id AS mergedIntoId, archived_at AS archivedAt, deleted_at AS deletedAt,
              created_by AS createdBy, updated_by AS updatedBy, created_at AS createdAt, updated_at AS updatedAt
       FROM task_labels ORDER BY id`,
    )
    .map((row) => taskLabelRowSchema.parse(row));
}

export function taskLabelIdsSql(taskIdColumn: "tasks.id" | "t.id"): string {
  return `(SELECT json_group_array(label_id) FROM task_label_assignments
           WHERE task_id = ${taskIdColumn}) AS label_ids`;
}

export function readTaskLabelGroups(tx: SqliteExecutor): TaskLabelGroupRow[] {
  return tx
    .all("SELECT id, name, name_key AS nameKey, selection FROM task_label_groups ORDER BY id")
    .map((row) => taskLabelGroupRowSchema.parse(row));
}

export function taskLabelPurgeAlarmOwner(id: string): string {
  return "tasks:purge-label:" + id;
}

export function writeTaskLabelLifecycle(
  ctx: WorkspaceMutationContext,
  label: TaskLabelRow,
  undoable = false,
): TaskLabelRow {
  const updated = { ...label, updatedAt: ctx.now, updatedBy: ctx.actorAccountId };
  ctx.tx.run(
    `UPDATE task_labels
     SET name = ?, name_key = ?, archived_at = ?, deleted_at = ?, updated_by = ?, updated_at = ?,
         lifecycle_operation_id = ?, lifecycle_actor_id = ?, deleted_by_name = ?
     WHERE id = ?`,
    updated.name,
    updated.nameKey,
    updated.archivedAt,
    updated.deletedAt,
    updated.updatedBy,
    updated.updatedAt,
    undoable ? ctx.mutationId : null,
    undoable ? ctx.actorAccountId : null,
    updated.deletedAt === null ? null : ctx.actorName,
    updated.id,
  );
  const owner = taskLabelPurgeAlarmOwner(updated.id);
  if (updated.deletedAt !== null) {
    ctx.scheduleAlarm(owner, updated.deletedAt + TASK_LABEL_RESTORE_WINDOW_MS);
  } else {
    ctx.cancelAlarm(owner);
  }
  ctx.emitChange({
    collection: TASK_LABELS_COLLECTION,
    op: "upsert",
    entityId: updated.id,
    payload: updated,
  });
  return updated;
}

export function restoreSelectedArchivedLabels(
  ctx: WorkspaceMutationContext,
  labelIds: readonly string[],
  restoreLabelIds: readonly string[],
): void {
  const assigned = new Set(labelIds);
  const restore = new Set(restoreLabelIds);
  for (const label of readTaskLabels(ctx.tx)) {
    if (
      restore.has(label.id) &&
      assigned.has(label.id) &&
      isCanonicalTaskLabel(label) &&
      label.archivedAt !== null
    ) {
      writeTaskLabelLifecycle(ctx, { ...label, archivedAt: null });
    }
  }
}
