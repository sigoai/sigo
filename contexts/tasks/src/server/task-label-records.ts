import type { SqliteExecutor } from "@sigo/sqlite-store";

import { taskLabelGroupRowSchema, type TaskLabelGroupRow } from "../contract/task-label-groups.ts";
import { taskLabelRowSchema, type TaskLabelRow } from "../contract/task-labels.ts";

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
