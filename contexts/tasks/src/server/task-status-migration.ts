import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import {
  TASK_STATUS_NAME_LIMIT,
  TASK_STATUS_ROLES,
  taskStatusNameKey,
  type TaskStatusColor,
  type TaskStatusRole,
} from "../contract.ts";
import { seedDefaultStatuses } from "./task-status-records.ts";

// Forward-only migration adding status colors, descriptions, merge/delete fields, metadata,
// and the independent Task status role table with default roles backfilled from legacy columns.
// The historical legacy columns are dropped by the following migration.

const legacyStatusRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  anchor: z.string().nullable(),
  is_default: z.number().int(),
  created_at: z.number().int(),
});

const LEGACY_STATUS_SLOT_ROLES = {
  in_progress: "work_started",
  in_review: "review_requested",
  changes_requested: "changes_requested",
  accepted: "accepted",
  canceled: "canceled",
  duplicate: "duplicate",
} as const satisfies Record<string, TaskStatusRole>;
type LegacyStatusSlot = keyof typeof LEGACY_STATUS_SLOT_ROLES;

const LEGACY_STATUS_SLOT_COLORS: Readonly<Record<LegacyStatusSlot | "default", TaskStatusColor>> = {
  default: "label-gray",
  in_progress: "label-yellow",
  in_review: "label-blue",
  changes_requested: "label-red",
  accepted: "label-green",
  canceled: "label-gray",
  duplicate: "label-gray",
};

function legacySlot(raw: string | null): LegacyStatusSlot | null {
  if (raw === null) return null;
  switch (raw) {
    case "in_progress":
    case "in_review":
    case "changes_requested":
    case "accepted":
    case "canceled":
    case "duplicate":
      return raw;
    default:
      return null;
  }
}

function legacyRoles(slot: LegacyStatusSlot | null, legacyDefault: boolean): TaskStatusRole[] {
  const roles = new Set<TaskStatusRole>();
  if (legacyDefault) roles.add("new_task");
  if (slot !== null) roles.add(LEGACY_STATUS_SLOT_ROLES[slot]);
  return TASK_STATUS_ROLES.filter((role) => roles.has(role));
}

function legacyColor(slot: LegacyStatusSlot | null): TaskStatusColor {
  return slot === null ? LEGACY_STATUS_SLOT_COLORS.default : LEGACY_STATUS_SLOT_COLORS[slot];
}

function normalizeLegacyName(
  rawName: string,
  usedKeys: Set<string>,
): { readonly name: string; readonly nameKey: string } {
  const trimmed = rawName.trim();
  const truncated = Array.from(trimmed).slice(0, TASK_STATUS_NAME_LIMIT).join("").trimEnd();
  const base = truncated.length > 0 ? truncated : "Status";
  let name = base;
  let nameKey = taskStatusNameKey(name);
  let suffix = 2;
  while (usedKeys.has(nameKey)) {
    const suffixText = ` (${String(suffix)})`;
    const maxBaseLength = Math.max(1, TASK_STATUS_NAME_LIMIT - Array.from(suffixText).length);
    const prefix = Array.from(base).slice(0, maxBaseLength).join("").trimEnd();
    name = `${prefix}${suffixText}`;
    nameKey = taskStatusNameKey(name);
    suffix += 1;
  }
  usedKeys.add(nameKey);
  return { name, nameKey };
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

  const usedNameKeys = new Set<string>();
  for (const row of rows) {
    const slot = legacySlot(row.anchor);
    const roles = legacyRoles(slot, row.is_default === 1);
    const normalized = normalizeLegacyName(row.name, usedNameKeys);
    tx.run(
      `UPDATE task_statuses
       SET name = ?, name_key = ?, description = '', color = ?, merged_into_id = NULL,
           deleted_at = NULL, created_by = '', updated_by = '', updated_at = ?
       WHERE id = ?`,
      normalized.name,
      normalized.nameKey,
      legacyColor(slot),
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
