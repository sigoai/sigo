import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import {
  DEFAULT_NEW_TASK_STATUS_ID,
  DEFAULT_TASK_STATUSES,
  formatTaskIdentifier,
  taskDescriptionSourceSchema,
  taskEventKindSchema,
  taskEventPayloadSchema,
  taskLabelIdsSchema,
  taskPrioritySchema,
  taskStatusAnchorSchema,
  taskStatusCategorySchema,
  type TaskEvent,
  type TaskRow,
  type TaskStatusRow,
} from "../contract.ts";
import { taskLabelIdsSql } from "./task-label-records.ts";

// Stored Task row schemas, converters, and status helpers (SIGO-652, ADR-0059, ADR-0060).

const TASK_NUMBER_COUNTER: string = "task_number";
const TASK_PURGE_ALARM_PREFIX = "tasks:purge:";

export function taskPurgeAlarmOwner(taskId: string): string {
  return `${TASK_PURGE_ALARM_PREFIX}${taskId}`;
}

export { TASK_NUMBER_COUNTER };

const storedStatusRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  category: taskStatusCategorySchema,
  position: z.number().int(),
  anchor: taskStatusAnchorSchema.nullable(),
  is_default: z.number().int(),
});

const storedTaskRowSchema = z.object({
  id: z.string(),
  number: z.number().int().positive(),
  title: z.string(),
  status_id: z.string(),
  priority: taskPrioritySchema,
  owner_id: z.string().nullable(),
  due_date: z.string().nullable(),
  description_markdown: z.string(),
  description_source: taskDescriptionSourceSchema,
  project_id: z.string().nullable(),
  parent_task_id: z.string().nullable(),
  sort_key: z.string().nullable(),
  delete_root_id: z.string().nullable(),
  position_operation_id: z.string().nullable(),
  label_ids: z.string(),
  created_by: z.string(),
  created_at: z.number().int(),
  updated_at: z.number().int(),
  deleted_at: z.number().int().nullable(),
  deleted_by: z.string().nullable(),
  deleted_by_name: z.string().nullable(),
});
export interface StoredTaskRow {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly status_id: string;
  readonly priority: TaskRow["priority"];
  readonly owner_id: string | null;
  readonly due_date: string | null;
  readonly description_markdown: string;
  readonly description_source: TaskRow["descriptionSource"];
  readonly project_id: string | null;
  readonly parent_task_id: string | null;
  readonly sort_key: string | null;
  readonly delete_root_id: string | null;
  readonly position_operation_id: string | null;
  readonly label_ids: string;
  readonly created_by: string;
  readonly created_at: number;
  readonly updated_at: number;
  readonly deleted_at: number | null;
  readonly deleted_by: string | null;
  readonly deleted_by_name: string | null;
}

const storedEventRowSchema = z.object({
  id: z.string(),
  task_id: z.string(),
  kind: taskEventKindSchema,
  actor_account_id: z.string().nullable(),
  actor_name: z.string().nullable(),
  via: z.string().nullable(),
  reason: z.string().nullable(),
  from_value: z.string().nullable(),
  to_value: z.string().nullable(),
  previous_owner_name: z.string().nullable().optional(),
  next_owner_name: z.string().nullable().optional(),
  payload_json: z.string().nullable(),
  note: z.string().nullable(),
  created_at: z.number().int(),
});

export const TASK_SELECT_COLUMNS: string = `
  id, number, title, status_id, priority, owner_id, due_date,
  description_markdown, description_source, project_id, parent_task_id,
  sort_key, delete_root_id, position_operation_id, ${taskLabelIdsSql("tasks.id")},
  created_by, created_at, updated_at, deleted_at, deleted_by, deleted_by_name
`;

export function toStatusRow(raw: Record<string, unknown>): TaskStatusRow {
  const row = storedStatusRowSchema.parse(raw);
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    position: row.position,
    anchor: row.anchor,
    isDefault: row.is_default === 1,
  };
}

function isTaskPriorityValue(value: unknown): value is TaskRow["priority"] {
  return (
    value === "none" ||
    value === "urgent" ||
    value === "high" ||
    value === "medium" ||
    value === "low"
  );
}

export function parseStoredTaskRowFast(raw: Record<string, unknown>): StoredTaskRow {
  const id = raw["id"];
  const number = raw["number"];
  const title = raw["title"];
  const statusId = raw["status_id"];
  const priority = raw["priority"];
  const ownerId = raw["owner_id"];
  const dueDate = raw["due_date"];
  const descriptionMarkdown = raw["description_markdown"];
  const descriptionSource = raw["description_source"];
  const projectId = raw["project_id"];
  const parentTaskId = raw["parent_task_id"];
  const sortKey = raw["sort_key"];
  const deleteRootId = raw["delete_root_id"];
  const operationId = raw["position_operation_id"];
  const labelIds = raw["label_ids"];
  const createdBy = raw["created_by"];
  const createdAt = raw["created_at"];
  const updatedAt = raw["updated_at"];
  const deletedAt = raw["deleted_at"];
  const deletedBy = raw["deleted_by"];
  const deletedByName = raw["deleted_by_name"];

  if (
    typeof id === "string" &&
    typeof number === "number" &&
    Number.isInteger(number) &&
    number > 0 &&
    typeof title === "string" &&
    typeof statusId === "string" &&
    isTaskPriorityValue(priority) &&
    (ownerId === null || typeof ownerId === "string") &&
    (dueDate === null || typeof dueDate === "string") &&
    typeof descriptionMarkdown === "string" &&
    (descriptionSource === "client" || descriptionSource === "markdown") &&
    (projectId === null || typeof projectId === "string") &&
    (parentTaskId === null || typeof parentTaskId === "string") &&
    (sortKey === null || typeof sortKey === "string") &&
    (deleteRootId === null || typeof deleteRootId === "string") &&
    (operationId === null || typeof operationId === "string") &&
    typeof labelIds === "string" &&
    typeof createdBy === "string" &&
    typeof createdAt === "number" &&
    typeof updatedAt === "number" &&
    (deletedAt === null || typeof deletedAt === "number") &&
    (deletedBy === null || typeof deletedBy === "string") &&
    (deletedByName === null || typeof deletedByName === "string")
  ) {
    return {
      id,
      number,
      title,
      status_id: statusId,
      priority,
      owner_id: ownerId,
      due_date: dueDate,
      description_markdown: descriptionMarkdown,
      description_source: descriptionSource,
      project_id: projectId,
      parent_task_id: parentTaskId,
      sort_key: sortKey,
      delete_root_id: deleteRootId,
      position_operation_id: operationId,
      label_ids: labelIds,
      created_by: createdBy,
      created_at: createdAt,
      updated_at: updatedAt,
      deleted_at: deletedAt,
      deleted_by: deletedBy,
      deleted_by_name: deletedByName,
    };
  }
  return storedTaskRowSchema.parse(raw);
}

export function parseStoredTaskRow(raw: Record<string, unknown>): StoredTaskRow {
  return storedTaskRowSchema.parse(raw);
}

export function toTaskRow(
  row: StoredTaskRow,
  workspaceKey: string,
  projectId: string | null,
): TaskRow {
  return {
    id: row.id,
    number: row.number,
    identifier: formatTaskIdentifier(workspaceKey, row.number),
    title: row.title,
    statusId: row.status_id,
    priority: row.priority,
    ownerId: row.owner_id,
    dueDate: row.due_date,
    descriptionMarkdown: row.description_markdown,
    descriptionSource: row.description_source,
    projectId,
    parentTaskId: row.parent_task_id,
    sortKey: row.sort_key,
    labelIds: row.label_ids === "[]" ? [] : taskLabelIdsSchema.parse(JSON.parse(row.label_ids)),
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
    deletedBy: row.deleted_by,
  };
}

export function toTaskEvent(raw: Record<string, unknown>): TaskEvent {
  const row = storedEventRowSchema.parse(raw);
  return {
    id: row.id,
    taskId: row.task_id,
    kind: row.kind,
    actorAccountId: row.actor_account_id,
    actorName: row.actor_name,
    ...(row.via !== null && { via: row.via }),
    ...(row.reason !== null && { reason: row.reason }),
    fromValue: row.from_value,
    toValue: row.to_value,
    ...(row.previous_owner_name !== undefined &&
      row.previous_owner_name !== null && { previousOwnerName: row.previous_owner_name }),
    ...(row.next_owner_name !== undefined &&
      row.next_owner_name !== null && { nextOwnerName: row.next_owner_name }),
    ...(row.payload_json !== null && {
      payload: taskEventPayloadSchema.parse(JSON.parse(row.payload_json)),
    }),
    note: row.note,
    createdAt: row.created_at,
  };
}

export function seedDefaultStatuses(tx: SqliteExecutor, now: number): void {
  for (const status of DEFAULT_TASK_STATUSES) {
    tx.run(
      `INSERT OR IGNORE INTO task_statuses (id, name, category, position, anchor, is_default, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      status.id,
      status.name,
      status.category,
      status.position,
      status.anchor,
      status.isDefault ? 1 : 0,
      now,
    );
  }
}

export function ensureStatusesPresent(tx: SqliteExecutor, now: number): void {
  const existing = tx.get("SELECT id FROM task_statuses LIMIT 1");
  if (!existing) seedDefaultStatuses(tx, now);
}

export function readStatusById(tx: SqliteExecutor, statusId: string): TaskStatusRow | null {
  const raw = tx.get(
    "SELECT id, name, category, position, anchor, is_default FROM task_statuses WHERE id = ?",
    statusId,
  );
  return raw ? toStatusRow(raw) : null;
}

export function readDefaultStatusId(tx: SqliteExecutor): string {
  const raw = tx.get("SELECT id FROM task_statuses WHERE is_default = 1 LIMIT 1");
  if (raw && typeof raw["id"] === "string") return raw["id"];
  return DEFAULT_NEW_TASK_STATUS_ID;
}

export function readStoredTask(tx: SqliteExecutor, id: string): StoredTaskRow | null {
  const raw = tx.get(`SELECT ${TASK_SELECT_COLUMNS} FROM tasks WHERE id = ?`, id);
  return raw ? storedTaskRowSchema.parse(raw) : null;
}
