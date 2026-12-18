import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import {
  TASK_STATUS_ROLES,
  defaultTaskStatusColor,
  taskStatusAnchorSchema,
  taskStatusNameKey,
  taskStatusRolesFromLegacy,
  type TaskStatusAnchor,
} from "../contract.ts";
import { seedDefaultStatuses } from "./task-status-records.ts";

// Forward-only migration adding status colors, descriptions, merge/delete fields, metadata,
// and the independent Task status role table with default roles backfilled from legacy columns.
// Legacy `anchor` and `is_default` columns stay until SIGO-1074 removes them.

const legacyStatusRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  anchor: z.string().nullable(),
  is_default: z.number().int(),
  created_at: z.number().int(),
});

function legacyAnchor(raw: string | null): TaskStatusAnchor | null {
  if (raw === null) return null;
  return taskStatusAnchorSchema.safeParse(raw).data ?? null;
}

export function migrateTaskStatuses(tx: SqliteExecutor): string {
  const roleCheck = TASK_STATUS_ROLES.map((role) => `'${role}'`).join(", ");
  tx.exec(`
    ALTER TABLE task_statuses ADD COLUMN name_key TEXT NOT NULL DEFAULT '';
    ALTER TABLE task_statuses ADD COLUMN description TEXT NOT NULL DEFAULT '';
    ALTER TABLE task_statuses ADD COLUMN color TEXT NOT NULL DEFAULT 'label-gray';
    ALTER TABLE task_statuses ADD COLUMN merged_into_id TEXT REFERENCES task_statuses(id) ON DELETE CASCADE;
    ALTER TABLE task_statuses ADD COLUMN deleted_at INTEGER;
    ALTER TABLE task_statuses ADD COLUMN created_by TEXT NOT NULL DEFAULT '';
    ALTER TABLE task_statuses ADD COLUMN updated_by TEXT NOT NULL DEFAULT '';
    ALTER TABLE task_statuses ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;

    CREATE TABLE task_status_roles (
      role TEXT PRIMARY KEY CHECK (role IN (${roleCheck})),
      status_id TEXT NOT NULL REFERENCES task_statuses(id)
    );

    CREATE INDEX task_statuses_merge_target_idx ON task_statuses (merged_into_id)
      WHERE merged_into_id IS NOT NULL;
    CREATE INDEX task_statuses_deleted_idx ON task_statuses (deleted_at)
      WHERE deleted_at IS NOT NULL;
    CREATE INDEX task_status_roles_status_idx ON task_status_roles (status_id);
  `);

  const rows = tx
    .all(
      `SELECT id, name, anchor, is_default, created_at
       FROM task_statuses
       ORDER BY
         CASE category
           WHEN 'backlog' THEN 0
           WHEN 'unstarted' THEN 1
           WHEN 'started' THEN 2
           WHEN 'completed' THEN 3
           WHEN 'canceled' THEN 4
           ELSE 5
         END ASC,
         position ASC,
         id ASC`,
    )
    .map((raw) => legacyStatusRowSchema.parse(raw));

  if (rows.length === 0) {
    seedDefaultStatuses(tx, 0);
  }

  for (const row of rows) {
    const anchor = legacyAnchor(row.anchor);
    const roles = taskStatusRolesFromLegacy(anchor, row.is_default === 1);
    tx.run(
      `UPDATE task_statuses
       SET name_key = ?, description = '', color = ?, merged_into_id = NULL, deleted_at = NULL,
           created_by = '', updated_by = '', updated_at = ?
       WHERE id = ?`,
      taskStatusNameKey(row.name),
      defaultTaskStatusColor(anchor),
      row.created_at,
      row.id,
    );
    for (const role of roles) {
      tx.run(
        "INSERT OR REPLACE INTO task_status_roles (role, status_id) VALUES (?, ?)",
        role,
        row.id,
      );
    }
  }

  return `
    CREATE UNIQUE INDEX task_statuses_live_name_idx ON task_statuses (name_key)
      WHERE merged_into_id IS NULL AND deleted_at IS NULL;
  `;
}
