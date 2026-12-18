import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import {
  DEFAULT_NEW_TASK_STATUS_ID,
  DEFAULT_TASK_STATUSES,
  sortTaskStatusRoles,
  taskStatusAnchorFromRoles,
  taskStatusCategorySchema,
  taskStatusColorSchema,
  taskStatusIsDefaultFromRoles,
  taskStatusRoleSchema,
  taskStatusRowSchema,
  type TaskStatusRole,
  type TaskStatusRow,
} from "../contract.ts";

// Task status row reads, default seeding, and role lookup inside `WorkspaceStore` (ADR-0088).

const STATUS_SELECT_COLUMNS: string = `
  id, name, name_key AS nameKey, description, color, category, position,
  merged_into_id AS mergedIntoId, deleted_at AS deletedAt,
  created_by AS createdBy, updated_by AS updatedBy, created_at AS createdAt, updated_at AS updatedAt
`;

const storedTaskStatusRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  nameKey: z.string(),
  description: z.string(),
  color: taskStatusColorSchema,
  category: taskStatusCategorySchema,
  position: z.number().int(),
  mergedIntoId: z.string().nullable(),
  deletedAt: z.number().int().nullable(),
  createdBy: z.string(),
  updatedBy: z.string(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
type StoredTaskStatusRow = z.infer<typeof storedTaskStatusRowSchema>;

const statusRoleRowSchema = z.object({
  role: taskStatusRoleSchema,
  statusId: z.string(),
});

function readRolesByStatus(tx: SqliteExecutor): Map<string, TaskStatusRole[]> {
  const rolesByStatus = new Map<string, TaskStatusRole[]>();
  const rows = tx
    .all("SELECT role, status_id AS statusId FROM task_status_roles")
    .map((raw) => statusRoleRowSchema.parse(raw));
  for (const row of rows) {
    const roles = rolesByStatus.get(row.statusId);
    if (roles) roles.push(row.role);
    else rolesByStatus.set(row.statusId, [row.role]);
  }
  return rolesByStatus;
}

function toStatusRowFromStored(
  row: StoredTaskStatusRow,
  roles: readonly TaskStatusRole[],
): TaskStatusRow {
  const sortedRoles = sortTaskStatusRoles(roles);
  return taskStatusRowSchema.parse({
    id: row.id,
    name: row.name,
    nameKey: row.nameKey,
    description: row.description,
    color: row.color,
    category: row.category,
    position: row.position,
    roles: sortedRoles,
    mergedIntoId: row.mergedIntoId,
    deletedAt: row.deletedAt,
    anchor: taskStatusAnchorFromRoles(sortedRoles),
    isDefault: taskStatusIsDefaultFromRoles(sortedRoles),
    createdBy: row.createdBy,
    updatedBy: row.updatedBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}

export function toStatusRow(
  raw: Record<string, unknown>,
  roles: readonly TaskStatusRole[],
): TaskStatusRow {
  return toStatusRowFromStored(storedTaskStatusRowSchema.parse(raw), roles);
}

export function readTaskStatuses(tx: SqliteExecutor): TaskStatusRow[] {
  const rolesByStatus = readRolesByStatus(tx);
  return tx
    .all(
      `SELECT ${STATUS_SELECT_COLUMNS}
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
    .map((raw) => {
      const row = storedTaskStatusRowSchema.parse(raw);
      return toStatusRowFromStored(row, rolesByStatus.get(row.id) ?? []);
    });
}

export function readStatusById(tx: SqliteExecutor, statusId: string): TaskStatusRow | null {
  const raw = tx.get(`SELECT ${STATUS_SELECT_COLUMNS} FROM task_statuses WHERE id = ?`, statusId);
  if (!raw) return null;
  const row = storedTaskStatusRowSchema.parse(raw);
  const roles = readRolesByStatus(tx).get(statusId) ?? [];
  return toStatusRowFromStored(row, roles);
}

export function readTaskStatusRoleStatusId(
  tx: SqliteExecutor,
  role: TaskStatusRole,
): string | null {
  const raw = tx.get("SELECT status_id AS statusId FROM task_status_roles WHERE role = ?", role);
  return raw && typeof raw["statusId"] === "string" ? raw["statusId"] : null;
}

export function readDefaultStatusId(tx: SqliteExecutor): string {
  return readTaskStatusRoleStatusId(tx, "new_task") ?? DEFAULT_NEW_TASK_STATUS_ID;
}

export function seedDefaultStatuses(tx: SqliteExecutor, now: number): void {
  for (const status of DEFAULT_TASK_STATUSES) {
    tx.run(
      `INSERT OR IGNORE INTO task_statuses (
         id, name, name_key, description, color, category, position, anchor, is_default,
         merged_into_id, deleted_at, created_by, updated_by, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      status.id,
      status.name,
      status.nameKey,
      status.description,
      status.color,
      status.category,
      status.position,
      status.anchor,
      status.isDefault ? 1 : 0,
      status.mergedIntoId,
      status.deletedAt,
      status.createdBy,
      status.updatedBy,
      now,
      now,
    );
    for (const role of status.roles) {
      tx.run(
        "INSERT OR IGNORE INTO task_status_roles (role, status_id) VALUES (?, ?)",
        role,
        status.id,
      );
    }
  }
}

export function ensureStatusesPresent(tx: SqliteExecutor, now: number): void {
  const existing = tx.get("SELECT id FROM task_statuses LIMIT 1");
  if (!existing) seedDefaultStatuses(tx, now);
}
