import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import {
  formatTaskIdentifier,
  taskDescriptionSourceSchema,
  taskAssigneeSchema,
  taskEventKindSchema,
  taskDeliverySummarySchema,
  taskWorkSchema,
  taskEventPayloadSchema,
  taskLabelIdsSchema,
  taskPrioritySchema,
  type TaskEvent,
  type TaskRow,
  type TaskDeliverySummary,
  type TaskWork,
} from "../contract.ts";
import { taskLabelIdsSql } from "./task-label-records.ts";

// Stored Task row schemas, converters, and status helpers (SIGO-652, ADR-0059, ADR-0060).

const TASK_NUMBER_COUNTER: string = "task_number";
const TASK_PURGE_ALARM_PREFIX = "tasks:purge:";

export function taskPurgeAlarmOwner(taskId: string): string {
  return `${TASK_PURGE_ALARM_PREFIX}${taskId}`;
}

export { TASK_NUMBER_COUNTER };

const storedTaskRowSchema = z.object({
  id: z.string(),
  number: z.number().int().positive(),
  title: z.string(),
  status_id: z.string(),
  priority: taskPrioritySchema,
  assignee: z.string().nullable(),
  work_json: z.string().nullable(),
  delivery_json: z.string().nullable(),
  due_date: z.string().nullable(),
  description_markdown: z.string(),
  description_source: taskDescriptionSourceSchema,
  project_id: z.string().nullable(),
  outcome_id: z.string().nullable(),
  parent_task_id: z.string().nullable(),
  sub_task_order_key: z.string().nullable(),
  manual_order_key: z.string(),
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
  readonly assignee: string | null;
  readonly work_json: string | null;
  /** The newest Delivery revision, read with the Task from its own table. */
  readonly delivery_json: string | null;
  readonly due_date: string | null;
  readonly description_markdown: string;
  readonly description_source: TaskRow["descriptionSource"];
  readonly project_id: string | null;
  readonly outcome_id: string | null;
  readonly parent_task_id: string | null;
  readonly sub_task_order_key: string | null;
  readonly manual_order_key: string;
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
  previous_assignee_name: z.string().nullable().optional(),
  next_assignee_name: z.string().nullable().optional(),
  payload_json: z.string().nullable(),
  note: z.string().nullable(),
  created_at: z.number().int(),
});

/** Only here: the state of a Task's result is never stored a second time. */
export function taskDeliverySql(taskIdColumn: "tasks.id" | "t.id"): string {
  return `(SELECT json_object('revision', d.revision,
             'state', coalesce(json_extract(d.decision_json, '$.kind'), 'open'),
             'unmet', (SELECT count(*) FROM json_each(d.report_json, '$.findings') f
                       WHERE json_extract(f.value, '$.finding') != 'met'))
           FROM task_deliveries d WHERE d.task_id = ${taskIdColumn}
           ORDER BY d.revision DESC LIMIT 1) AS delivery_json`;
}

export const TASK_SELECT_COLUMNS: string = `
  id, number, title, status_id, priority, assignee, work_json, ${taskDeliverySql("tasks.id")}, due_date,
  description_markdown, description_source, project_id, outcome_id, parent_task_id,
  sub_task_order_key, manual_order_key, delete_root_id, position_operation_id, ${taskLabelIdsSql("tasks.id")},
  created_by, created_at, updated_at, deleted_at, deleted_by, deleted_by_name
`;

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
  const assignee = raw["assignee"];
  const work = raw["work_json"];
  const delivery = raw["delivery_json"];
  const dueDate = raw["due_date"];
  const descriptionMarkdown = raw["description_markdown"];
  const descriptionSource = raw["description_source"];
  const projectId = raw["project_id"];
  const outcomeId = raw["outcome_id"];
  const parentTaskId = raw["parent_task_id"];
  const subTaskOrderKey = raw["sub_task_order_key"];
  const manualOrderKey = raw["manual_order_key"];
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
    (work === null || typeof work === "string") &&
    (delivery === null || typeof delivery === "string") &&
    (assignee === null || typeof assignee === "string") &&
    (dueDate === null || typeof dueDate === "string") &&
    typeof descriptionMarkdown === "string" &&
    (descriptionSource === "client" || descriptionSource === "markdown") &&
    (outcomeId === null || typeof outcomeId === "string") &&
    (projectId === null || typeof projectId === "string") &&
    (parentTaskId === null || typeof parentTaskId === "string") &&
    (subTaskOrderKey === null || typeof subTaskOrderKey === "string") &&
    typeof manualOrderKey === "string" &&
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
      assignee,
      work_json: work,
      delivery_json: delivery,
      due_date: dueDate,
      description_markdown: descriptionMarkdown,
      description_source: descriptionSource,
      project_id: projectId,
      outcome_id: outcomeId,
      parent_task_id: parentTaskId,
      sub_task_order_key: subTaskOrderKey,
      manual_order_key: manualOrderKey,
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

export function parseAssignee(value: string | null): TaskRow["assignee"] {
  return value === null ? null : taskAssigneeSchema.parse(JSON.parse(value));
}

export function storeAssignee(value: TaskRow["assignee"]): string | null {
  return value === null ? null : JSON.stringify(taskAssigneeSchema.parse(value));
}

export function parseWork(work: string | null): TaskWork | undefined {
  return work === null ? undefined : taskWorkSchema.parse(JSON.parse(work));
}

export function parseDelivery(delivery: string | null): TaskDeliverySummary | undefined {
  return delivery === null ? undefined : taskDeliverySummarySchema.parse(JSON.parse(delivery));
}

export type TaskPlacement = Pick<TaskRow, "projectId" | "outcomeId">;

export function toTaskRow(
  row: StoredTaskRow,
  workspaceKey: string,
  placement: TaskPlacement,
): TaskRow {
  return {
    id: row.id,
    number: row.number,
    identifier: formatTaskIdentifier(workspaceKey, row.number),
    title: row.title,
    statusId: row.status_id,
    priority: row.priority,
    assignee: parseAssignee(row.assignee),
    ...(row.work_json !== null && { work: parseWork(row.work_json) }),
    ...(row.delivery_json !== null && { delivery: parseDelivery(row.delivery_json) }),
    dueDate: row.due_date,
    descriptionMarkdown: row.description_markdown,
    descriptionSource: row.description_source,
    ...placement,
    parentTaskId: row.parent_task_id,
    subTaskOrderKey: row.sub_task_order_key,
    manualOrderKey: row.manual_order_key,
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
    ...(row.previous_assignee_name !== undefined &&
      row.previous_assignee_name !== null && { previousAssigneeName: row.previous_assignee_name }),
    ...(row.next_assignee_name !== undefined &&
      row.next_assignee_name !== null && { nextAssigneeName: row.next_assignee_name }),
    ...(row.payload_json !== null && {
      payload: taskEventPayloadSchema.parse(JSON.parse(row.payload_json)),
    }),
    note: row.note,
    createdAt: row.created_at,
  };
}

export {
  ensureStatusesPresent,
  readStatusById,
  readTaskStatusRoleStatusId,
  readTaskStatuses,
  seedDefaultStatuses,
  toStatusRow,
} from "./task-status-records.ts";

export function readStoredTask(tx: SqliteExecutor, id: string): StoredTaskRow | null {
  const raw = tx.get(`SELECT ${TASK_SELECT_COLUMNS} FROM tasks WHERE id = ?`, id);
  return raw ? storedTaskRowSchema.parse(raw) : null;
}
