import type { SqliteExecutor } from "@sigo/sqlite-store";
import { uuidv7 } from "@sigo/workspaces/contract";
import {
  WorkspaceStoreError,
  readActiveProject,
  startProjectForTask,
  type WorkspaceContentModule,
  type WorkspaceMutationContext,
  type WorkspaceQueryContext,
  type WorkspaceSystemTxContext,
} from "@sigo/workspaces/server";
import { z } from "zod";

import {
  COMMENT_TASK_MUTATION,
  CREATE_TASK_MUTATION,
  DEFAULT_NEW_TASK_STATUS_ID,
  DEFAULT_TASK_STATUSES,
  DELETE_TASK_MUTATION,
  GET_DELETED_TASK_INFO_QUERY,
  GET_TASK_CONTEXT_QUERY,
  LIST_PROJECT_TASK_COMPLETIONS_QUERY,
  LIST_TASK_EVENTS_QUERY,
  MARKED_ACCEPTED_WITHOUT_REVIEW_NOTE,
  RESOLVE_TASK_BY_NUMBER_QUERY,
  SEARCH_TASKS_QUERY,
  RESTORE_TASK_MUTATION,
  TASKS_COLLECTION,
  TASK_COMMENTS_COLLECTION,
  TASK_COMPLETIONS_COLLECTION,
  TASK_RESTORE_WINDOW_MS,
  TASK_STATUSES_COLLECTION,
  UPDATE_TASK_MUTATION,
  canBeTaskOwner,
  canRestoreTask,
  commentTaskInputSchema,
  createTaskInputSchema,
  deleteTaskInputSchema,
  formatOwnerClearedNote,
  formatTaskIdentifier,
  getDeletedTaskInfoInputSchema,
  getTaskContextInputSchema,
  listProjectTaskCompletionsInputSchema,
  listTaskEventsInputSchema,
  resolveTaskByNumberInputSchema,
  restoreTaskInputSchema,
  taskDescriptionSourceSchema,
  taskCommentSchema,
  taskCompletionSchema,
  taskProjectContext,
  taskEventKindSchema,
  taskPrioritySchema,
  taskRestoreDeadline,
  taskStatusAnchorSchema,
  taskStatusCategorySchema,
  updateTaskInputSchema,
  type DeletedTaskConflictData,
  type DeletedTaskInfo,
  type ProjectTaskCompletion,
  type ResolveTaskByNumberResult,
  type TaskEvent,
  type TaskComment,
  type TaskContext,
  type TaskEventKind,
  type TaskRow,
  type TaskStatusRow,
} from "../contract.ts";
import { TASKS_DO_MIGRATIONS } from "./migrations.ts";
import { handleSearchTasksQuery } from "./task-search-query.ts";

// Full Task content module for `WorkspaceStore` (SIGO-652, ADR-0059, ADR-0060, Decision 0124).
// Executes mutations inside single SQLite transactions, emits entity lifecycle events through the kernel hook bus,
// never calls `CollabRoom` directly, and handles member departure & 30-day permanent purge alarms.

const TASK_NUMBER_COUNTER = "task_number";
const TASK_PURGE_ALARM_PREFIX = "tasks:purge:";

function taskPurgeAlarmOwner(taskId: string): string {
  return `${TASK_PURGE_ALARM_PREFIX}${taskId}`;
}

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
  created_by: z.string(),
  created_at: z.number().int(),
  updated_at: z.number().int(),
  deleted_at: z.number().int().nullable(),
  deleted_by: z.string().nullable(),
  deleted_by_name: z.string().nullable(),
});
type StoredTaskRow = z.infer<typeof storedTaskRowSchema>;

const storedEventRowSchema = z.object({
  id: z.string(),
  task_id: z.string(),
  kind: taskEventKindSchema,
  actor_account_id: z.string().nullable(),
  actor_name: z.string().nullable(),
  from_value: z.string().nullable(),
  to_value: z.string().nullable(),
  previous_owner_name: z.string().nullable().optional(),
  next_owner_name: z.string().nullable().optional(),
  note: z.string().nullable(),
  created_at: z.number().int(),
});

const TASK_SELECT_COLUMNS = `
  id, number, title, status_id, priority, owner_id, due_date,
  description_markdown, description_source, project_id, parent_task_id,
  created_by, created_at, updated_at, deleted_at, deleted_by, deleted_by_name
`;

function toStatusRow(raw: Record<string, unknown>): TaskStatusRow {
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

function parseStoredTaskRowFast(raw: Record<string, unknown>): StoredTaskRow {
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

function toTaskRow(row: StoredTaskRow, workspaceKey: string, projectId: string | null): TaskRow {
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
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
    deletedBy: row.deleted_by,
  };
}

function toTaskEvent(raw: Record<string, unknown>): TaskEvent {
  const row = storedEventRowSchema.parse(raw);
  return {
    id: row.id,
    taskId: row.task_id,
    kind: row.kind,
    actorAccountId: row.actor_account_id,
    actorName: row.actor_name,
    fromValue: row.from_value,
    toValue: row.to_value,
    ...(row.previous_owner_name !== undefined &&
      row.previous_owner_name !== null && { previousOwnerName: row.previous_owner_name }),
    ...(row.next_owner_name !== undefined &&
      row.next_owner_name !== null && { nextOwnerName: row.next_owner_name }),
    note: row.note,
    createdAt: row.created_at,
  };
}

function seedDefaultStatuses(tx: SqliteExecutor, now: number): void {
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

function ensureStatusesPresent(tx: SqliteExecutor, now: number): void {
  const existing = tx.get("SELECT id FROM task_statuses LIMIT 1");
  if (!existing) seedDefaultStatuses(tx, now);
}

function readStatusById(tx: SqliteExecutor, statusId: string): TaskStatusRow | null {
  const raw = tx.get(
    "SELECT id, name, category, position, anchor, is_default FROM task_statuses WHERE id = ?",
    statusId,
  );
  return raw ? toStatusRow(raw) : null;
}

function readDefaultStatusId(tx: SqliteExecutor): string {
  const raw = tx.get("SELECT id FROM task_statuses WHERE is_default = 1 LIMIT 1");
  if (raw && typeof raw["id"] === "string") return raw["id"];
  return DEFAULT_NEW_TASK_STATUS_ID;
}

function recordTaskEvent(
  tx: SqliteExecutor,
  event: {
    readonly taskId: string;
    readonly kind: TaskEventKind;
    readonly actorAccountId: string | null;
    readonly actorName: string | null;
    readonly fromValue: string | null;
    readonly toValue: string | null;
    readonly previousOwnerName?: string | null | undefined;
    readonly nextOwnerName?: string | null | undefined;
    readonly note: string | null;
    readonly createdAt: number;
  },
): string {
  const id = uuidv7(event.createdAt);
  tx.run(
    `INSERT INTO task_events (
       id, task_id, kind, actor_account_id, actor_name,
       from_value, to_value, previous_owner_name, next_owner_name, note, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    event.taskId,
    event.kind,
    event.actorAccountId,
    event.actorName,
    event.fromValue,
    event.toValue,
    event.previousOwnerName ?? null,
    event.nextOwnerName ?? null,
    event.note,
    event.createdAt,
  );
  return id;
}

function emitTaskCompletion(ctx: WorkspaceMutationContext, id: string, taskId: string): void {
  ctx.emitChange({
    collection: TASK_COMPLETIONS_COLLECTION,
    op: "upsert",
    entityId: id,
    payload: {
      id,
      taskId,
      actorAccountId: ctx.actorAccountId,
      actorName: ctx.actorName,
      createdAt: ctx.now,
    },
  });
}

function readStoredTask(tx: SqliteExecutor, id: string): StoredTaskRow | null {
  const raw = tx.get(`SELECT ${TASK_SELECT_COLUMNS} FROM tasks WHERE id = ?`, id);
  return raw ? storedTaskRowSchema.parse(raw) : null;
}

function readTaskRoot(
  tx: SqliteExecutor,
  task: StoredTaskRow,
  childId?: string,
): StoredTaskRow | null {
  const visited = new Set(childId === undefined ? [] : [childId]);
  let current: StoredTaskRow | null = task;
  while (current) {
    if (visited.has(current.id)) {
      if (childId !== undefined) {
        throw new WorkspaceStoreError("INVALID_MUTATION", "Task parent would create a cycle.");
      }
      return null;
    }
    if (current.parent_task_id === null) return current;
    visited.add(current.id);
    current = readStoredTask(tx, current.parent_task_id);
  }
  return null;
}

function projectForTask(tx: SqliteExecutor, task: StoredTaskRow): string | null {
  return readTaskRoot(tx, task)?.project_id ?? null;
}

function assertActiveProject(tx: SqliteExecutor, projectId: string | null | undefined): void {
  if (projectId && !readActiveProject(tx, projectId)) {
    throw new WorkspaceStoreError(
      "INVALID_MUTATION",
      "Choose an active Project in this Workspace.",
    );
  }
}

function projectFromParent(
  tx: SqliteExecutor,
  taskId: string,
  parentId: string,
  assignedProjectId: string | null | undefined,
): string | null {
  if (assignedProjectId !== undefined) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "A sub-task follows its parent's Project.");
  }
  const parent = readStoredTask(tx, parentId);
  if (!parent || parent.deleted_at !== null) {
    throw new WorkspaceStoreError(
      "INVALID_MUTATION",
      "Choose an active parent Task in this Workspace.",
    );
  }
  const root = readTaskRoot(tx, parent, taskId);
  if (!root) throw new WorkspaceStoreError("INVALID_MUTATION", "Parent Task has no root.");
  return root.project_id;
}

function emitTask(ctx: Pick<WorkspaceSystemTxContext, "emitChange">, task: TaskRow): void {
  ctx.emitChange({ collection: TASKS_COLLECTION, op: "upsert", entityId: task.id, payload: task });
}

function emitTaskDescendants(
  ctx: Pick<WorkspaceSystemTxContext, "tx" | "emitChange" | "workspaceKey">,
  parentId: string,
  projectId: string | null,
): void {
  const descendants = ctx.tx.all(
    `WITH RECURSIVE descendants(id) AS (
       SELECT id FROM tasks WHERE parent_task_id = ?
       UNION
       SELECT t.id FROM tasks t JOIN descendants d ON t.parent_task_id = d.id
     )
     SELECT ${TASK_SELECT_COLUMNS} FROM tasks
     WHERE id IN (SELECT id FROM descendants) AND id != ? AND deleted_at IS NULL
     ORDER BY number`,
    parentId,
    parentId,
  );
  for (const row of descendants) {
    emitTask(ctx, toTaskRow(parseStoredTaskRowFast(row), ctx.workspaceKey, projectId));
  }
}

function assertValidOwner(ctx: WorkspaceMutationContext, ownerId: string | null): void {
  if (ownerId === null) return;
  const member = ctx.getMember(ownerId);
  if (!member || !canBeTaskOwner(member.role)) {
    throw new WorkspaceStoreError(
      "INVALID_MUTATION",
      "Task owner must be a Workspace Owner or Member.",
    );
  }
}

function buildDeletedTaskConflictError(
  row: StoredTaskRow,
  workspaceKey: string,
): WorkspaceStoreError {
  const identifier = formatTaskIdentifier(workspaceKey, row.number);
  const deletedBy = row.deleted_by ?? "";
  const deletedByName = row.deleted_by_name ?? (deletedBy || "someone");
  const deletedAt = row.deleted_at ?? row.updated_at;
  const data: DeletedTaskConflictData = {
    reason: "task_deleted",
    taskId: row.id,
    identifier,
    deletedBy,
    deletedByName,
    deletedAt,
  };
  return new WorkspaceStoreError("CONFLICT", `${identifier} was deleted by ${deletedByName}`, data);
}

function buildDeletedTaskInfo(
  row: StoredTaskRow,
  ctx: Pick<WorkspaceQueryContext, "workspaceKey" | "actorAccountId" | "actorRole" | "now">,
): DeletedTaskInfo {
  const deletedAt = row.deleted_at ?? row.updated_at;
  const deletedBy = row.deleted_by ?? "";
  const deletedByName = row.deleted_by_name ?? (deletedBy || "Former member");
  return {
    taskId: row.id,
    number: row.number,
    identifier: formatTaskIdentifier(ctx.workspaceKey, row.number),
    title: row.title,
    deletedBy,
    deletedByName,
    deletedAt,
    restoreDeadline: taskRestoreDeadline(deletedAt),
    canRestore: canRestoreTask({
      actorAccountId: ctx.actorAccountId,
      actorRole: ctx.actorRole,
      deletedBy: row.deleted_by,
      deletedAt,
      now: ctx.now,
    }),
  };
}

function handleCreateTask(ctx: WorkspaceMutationContext, rawPayload: unknown): { task: TaskRow } {
  const parsed = createTaskInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid create task input.");
  }
  ensureStatusesPresent(ctx.tx, ctx.now);

  const input = parsed.data;
  const existing = ctx.tx.get("SELECT id FROM tasks WHERE id = ?", input.id);
  if (existing) {
    throw new WorkspaceStoreError("CONFLICT", "Task id already exists.");
  }

  const descriptionSource = input.descriptionSource ?? "client";
  if (
    descriptionSource === "client" &&
    input.descriptionMarkdown !== undefined &&
    input.descriptionMarkdown.length > 0
  ) {
    throw new WorkspaceStoreError(
      "INVALID_MUTATION",
      "Client Task creation must not supply descriptionMarkdown.",
    );
  }
  const descriptionMarkdown =
    descriptionSource === "markdown" ? (input.descriptionMarkdown ?? "") : "";

  const statusId = input.statusId ?? readDefaultStatusId(ctx.tx);
  const status = readStatusById(ctx.tx, statusId);
  if (!status) {
    throw new WorkspaceStoreError("INVALID_MUTATION", `Unknown Task status: ${statusId}`);
  }

  const ownerId = input.ownerId ?? null;
  assertValidOwner(ctx, ownerId);

  const parentTaskId = input.parentTaskId ?? null;
  if (parentTaskId !== null && parentTaskId === input.id) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "A Task cannot be its own parent.");
  }

  const priority = input.priority ?? "none";
  const dueDate = input.dueDate ?? null;
  const projectId =
    parentTaskId === null
      ? (input.projectId ?? null)
      : projectFromParent(ctx.tx, input.id, parentTaskId, input.projectId);
  if (parentTaskId === null) assertActiveProject(ctx.tx, projectId);
  const number = ctx.nextCounter(TASK_NUMBER_COUNTER);

  ctx.tx.run(
    `INSERT INTO tasks (
       id, number, title, status_id, priority, owner_id, due_date,
       description_markdown, description_source, project_id, parent_task_id,
       created_by, created_at, updated_at, deleted_at, deleted_by, deleted_by_name
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)`,
    input.id,
    number,
    input.title,
    statusId,
    priority,
    ownerId,
    dueDate,
    descriptionMarkdown,
    descriptionSource,
    parentTaskId === null ? projectId : null,
    parentTaskId,
    ctx.actorAccountId,
    ctx.now,
    ctx.now,
  );

  const creationEventId = recordTaskEvent(ctx.tx, {
    taskId: input.id,
    kind: "created",
    actorAccountId: ctx.actorAccountId,
    actorName: ctx.actorName,
    fromValue: null,
    toValue: input.title,
    note: null,
    createdAt: ctx.now,
  });

  const task: TaskRow = {
    id: input.id,
    number,
    identifier: formatTaskIdentifier(ctx.workspaceKey, number),
    title: input.title,
    statusId,
    priority,
    ownerId,
    dueDate,
    descriptionMarkdown,
    descriptionSource,
    projectId,
    parentTaskId,
    createdBy: ctx.actorAccountId,
    createdAt: ctx.now,
    updatedAt: ctx.now,
    deletedAt: null,
    deletedBy: null,
  };

  emitTask(ctx, task);
  if (status.category === "completed") emitTaskCompletion(ctx, creationEventId, task.id);

  if (task.projectId !== null && status.category === "started") {
    startProjectForTask(ctx, task.projectId);
  }

  return { task };
}

function handleUpdateTask(ctx: WorkspaceMutationContext, rawPayload: unknown): { task: TaskRow } {
  const parsed = updateTaskInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid update task input.");
  }
  const input = parsed.data;
  const hasField =
    input.title !== undefined ||
    input.statusId !== undefined ||
    input.priority !== undefined ||
    input.ownerId !== undefined ||
    input.dueDate !== undefined ||
    input.projectId !== undefined ||
    input.parentTaskId !== undefined;
  if (!hasField) {
    throw new WorkspaceStoreError(
      "INVALID_MUTATION",
      "Task update must include at least one field.",
    );
  }

  ensureStatusesPresent(ctx.tx, ctx.now);
  const existing = readStoredTask(ctx.tx, input.id);
  if (!existing) {
    throw new WorkspaceStoreError("NOT_FOUND", "Task not found.");
  }
  // Delete wins over concurrent edits (ADR-0059, Decision 0124).
  if (existing.deleted_at !== null) {
    throw buildDeletedTaskConflictError(existing, ctx.workspaceKey);
  }

  let nextStatusRow: TaskStatusRow | null = null;
  if (input.statusId !== undefined) {
    nextStatusRow = readStatusById(ctx.tx, input.statusId);
    if (!nextStatusRow) {
      throw new WorkspaceStoreError("INVALID_MUTATION", `Unknown Task status: ${input.statusId}`);
    }
  }
  if (input.ownerId !== undefined) {
    assertValidOwner(ctx, input.ownerId);
  }
  if (input.parentTaskId !== undefined && input.parentTaskId === existing.id) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "A Task cannot be its own parent.");
  }

  // Per-field LWW: only fields explicitly present in the patch overwrite existing columns.
  const nextTitle = input.title ?? existing.title;
  const nextStatusId = input.statusId ?? existing.status_id;
  const nextPriority = input.priority ?? existing.priority;
  const nextOwnerId = input.ownerId !== undefined ? input.ownerId : existing.owner_id;
  const nextDueDate = input.dueDate !== undefined ? input.dueDate : existing.due_date;
  const nextParentTaskId =
    input.parentTaskId !== undefined ? input.parentTaskId : existing.parent_task_id;
  const previousProjectId = projectForTask(ctx.tx, existing);
  let nextProjectId = previousProjectId;
  if (nextParentTaskId === null) {
    assertActiveProject(ctx.tx, input.projectId);
    if (input.projectId !== undefined) nextProjectId = input.projectId;
  } else if (input.parentTaskId !== undefined || input.projectId !== undefined) {
    nextProjectId = projectFromParent(ctx.tx, existing.id, nextParentTaskId, input.projectId);
  }

  const events: Array<{
    readonly kind: TaskEventKind;
    readonly fromValue: string | null;
    readonly toValue: string | null;
    readonly previousOwnerName?: string | null | undefined;
    readonly nextOwnerName?: string | null | undefined;
    readonly note: string | null;
  }> = [];

  if (nextTitle !== existing.title) {
    events.push({
      kind: "title_changed",
      fromValue: existing.title,
      toValue: nextTitle,
      note: null,
    });
  }
  if (nextStatusId !== existing.status_id) {
    const acceptedManually = nextStatusRow?.anchor === "accepted";
    events.push({
      kind: "status_changed",
      fromValue: existing.status_id,
      toValue: nextStatusId,
      note: acceptedManually ? MARKED_ACCEPTED_WITHOUT_REVIEW_NOTE : null,
    });
  }
  if (nextPriority !== existing.priority) {
    events.push({
      kind: "priority_changed",
      fromValue: existing.priority,
      toValue: nextPriority,
      note: null,
    });
  }
  if (nextOwnerId !== existing.owner_id) {
    const previousOwnerName = existing.owner_id
      ? (ctx.getMember(existing.owner_id)?.name ?? null)
      : null;
    const nextOwnerName = nextOwnerId ? (ctx.getMember(nextOwnerId)?.name ?? null) : null;
    events.push({
      kind: "owner_changed",
      fromValue: existing.owner_id,
      toValue: nextOwnerId,
      previousOwnerName,
      nextOwnerName,
      note: null,
    });
  }
  if (nextDueDate !== existing.due_date) {
    events.push({
      kind: "due_date_changed",
      fromValue: existing.due_date,
      toValue: nextDueDate,
      note: null,
    });
  }
  if (nextProjectId !== previousProjectId) {
    events.push({
      kind: "project_changed",
      fromValue: previousProjectId,
      toValue: nextProjectId,
      note:
        nextProjectId !== null ? (readActiveProject(ctx.tx, nextProjectId)?.name ?? null) : null,
    });
  }
  if (nextParentTaskId !== existing.parent_task_id) {
    events.push({
      kind: "parent_task_changed",
      fromValue: existing.parent_task_id,
      toValue: nextParentTaskId,
      note: null,
    });
  }

  if (events.length === 0) {
    return { task: toTaskRow(existing, ctx.workspaceKey, previousProjectId) };
  }

  ctx.tx.run(
    `UPDATE tasks
     SET title = ?, status_id = ?, priority = ?, owner_id = ?, due_date = ?,
         project_id = ?, parent_task_id = ?, updated_at = ?
     WHERE id = ?`,
    nextTitle,
    nextStatusId,
    nextPriority,
    nextOwnerId,
    nextDueDate,
    nextParentTaskId === null ? nextProjectId : null,
    nextParentTaskId,
    ctx.now,
    existing.id,
  );

  const previousCategory = nextStatusRow && readStatusById(ctx.tx, existing.status_id)?.category;
  for (const ev of events) {
    const eventId = recordTaskEvent(ctx.tx, {
      taskId: existing.id,
      kind: ev.kind,
      actorAccountId: ctx.actorAccountId,
      actorName: ctx.actorName,
      fromValue: ev.fromValue,
      toValue: ev.toValue,
      previousOwnerName: ev.previousOwnerName ?? null,
      nextOwnerName: ev.nextOwnerName ?? null,
      note: ev.note,
      createdAt: ctx.now,
    });
    if (
      ev.kind === "status_changed" &&
      nextStatusRow?.category === "completed" &&
      previousCategory !== "completed"
    ) {
      emitTaskCompletion(ctx, eventId, existing.id);
    }
  }

  const updated: StoredTaskRow = {
    ...existing,
    title: nextTitle,
    status_id: nextStatusId,
    priority: nextPriority,
    owner_id: nextOwnerId,
    due_date: nextDueDate,
    project_id: nextParentTaskId === null ? nextProjectId : null,
    parent_task_id: nextParentTaskId,
    updated_at: ctx.now,
  };
  const task = toTaskRow(updated, ctx.workspaceKey, nextProjectId);

  emitTask(ctx, task);
  if (nextProjectId !== previousProjectId) {
    emitTaskDescendants(ctx, task.id, nextProjectId);
  }

  if (
    task.projectId !== null &&
    nextStatusRow?.category === "started" &&
    previousCategory !== "started"
  ) {
    startProjectForTask(ctx, task.projectId);
  }

  return { task };
}

function handleDeleteTask(
  ctx: WorkspaceMutationContext,
  rawPayload: unknown,
): { deleted: true; deletedAt: number; restoreDeadline: number } {
  const parsed = deleteTaskInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid delete task input.");
  }
  const existing = readStoredTask(ctx.tx, parsed.data.id);
  if (!existing) {
    throw new WorkspaceStoreError("NOT_FOUND", "Task not found.");
  }
  if (existing.deleted_at !== null) {
    throw buildDeletedTaskConflictError(existing, ctx.workspaceKey);
  }

  const deleterName = ctx.actorName ?? ctx.actorAccountId;
  ctx.tx.run(
    `UPDATE tasks
     SET deleted_at = ?, deleted_by = ?, deleted_by_name = ?, updated_at = ?
     WHERE id = ?`,
    ctx.now,
    ctx.actorAccountId,
    deleterName,
    ctx.now,
    existing.id,
  );

  recordTaskEvent(ctx.tx, {
    taskId: existing.id,
    kind: "deleted",
    actorAccountId: ctx.actorAccountId,
    actorName: ctx.actorName,
    fromValue: null,
    toValue: null,
    note: null,
    createdAt: ctx.now,
  });

  ctx.emitChange({
    collection: TASKS_COLLECTION,
    op: "delete",
    entityId: existing.id,
    payload: null,
  });

  ctx.emitLifecycleEvent({
    kind: "entity_deleted",
    workspaceId: ctx.workspaceId,
    entityType: "task",
    entityId: existing.id,
    actorAccountId: ctx.actorAccountId,
    now: ctx.now,
  });

  const restoreDeadline = taskRestoreDeadline(ctx.now);
  ctx.scheduleAlarm(taskPurgeAlarmOwner(existing.id), restoreDeadline);

  return {
    deleted: true,
    deletedAt: ctx.now,
    restoreDeadline,
  };
}

function handleRestoreTask(ctx: WorkspaceMutationContext, rawPayload: unknown): { task: TaskRow } {
  const parsed = restoreTaskInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid restore task input.");
  }
  const existing = readStoredTask(ctx.tx, parsed.data.id);
  if (!existing) {
    throw new WorkspaceStoreError("NOT_FOUND", "Task not found.");
  }
  if (existing.deleted_at === null) {
    throw new WorkspaceStoreError("CONFLICT", "Task is not deleted.");
  }

  if (ctx.now >= taskRestoreDeadline(existing.deleted_at)) {
    throw new WorkspaceStoreError("CONFLICT", "Task restore window has expired.", {
      reason: "restore_expired",
    });
  }

  const allowed = canRestoreTask({
    actorAccountId: ctx.actorAccountId,
    actorRole: ctx.actorRole,
    deletedBy: existing.deleted_by,
    deletedAt: existing.deleted_at,
    now: ctx.now,
  });
  if (!allowed) {
    throw new WorkspaceStoreError(
      "FORBIDDEN",
      "Only the person who deleted this Task or the Workspace Owner can restore it.",
      { reason: "restore_forbidden" },
    );
  }

  ctx.tx.run(
    `UPDATE tasks
     SET deleted_at = NULL, deleted_by = NULL, deleted_by_name = NULL, updated_at = ?
     WHERE id = ?`,
    ctx.now,
    existing.id,
  );

  ctx.cancelAlarm(taskPurgeAlarmOwner(existing.id));

  recordTaskEvent(ctx.tx, {
    taskId: existing.id,
    kind: "restored",
    actorAccountId: ctx.actorAccountId,
    actorName: ctx.actorName,
    fromValue: null,
    toValue: null,
    note: null,
    createdAt: ctx.now,
  });

  const restored: StoredTaskRow = {
    ...existing,
    deleted_at: null,
    deleted_by: null,
    deleted_by_name: null,
    updated_at: ctx.now,
  };
  const task = toTaskRow(restored, ctx.workspaceKey, projectForTask(ctx.tx, restored));

  emitTask(ctx, task);

  ctx.emitLifecycleEvent({
    kind: "entity_restored",
    workspaceId: ctx.workspaceId,
    entityType: "task",
    entityId: task.id,
    actorAccountId: ctx.actorAccountId,
    now: ctx.now,
  });

  return { task };
}

function handleListEventsQuery(
  ctx: WorkspaceQueryContext,
  rawPayload: unknown,
): { events: TaskEvent[] } {
  const parsed = listTaskEventsInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid listTaskEvents query.");
  }
  const exists = ctx.store.get("SELECT id FROM tasks WHERE id = ?", parsed.data.taskId);
  if (!exists) {
    throw new WorkspaceStoreError("NOT_FOUND", "Task not found.");
  }
  const rows = ctx.store.all(
    `SELECT id, task_id, kind, actor_account_id, actor_name, from_value, to_value,
            previous_owner_name, next_owner_name, note, created_at
     FROM task_events
     WHERE task_id = ?
     ORDER BY created_at ASC, rowid ASC`,
    parsed.data.taskId,
  );
  return { events: rows.map(toTaskEvent) };
}

const projectCompletionRowSchema = taskCompletionSchema.extend({
  number: z.number().int().positive(),
});

// Completion history follows a Task when it moves. Keep the replica event independent of Project membership.
const taskCompletionEventColumns = `event.id, task.id AS taskId,
  event.actor_account_id AS actorAccountId, event.actor_name AS actorName, event.created_at AS createdAt`;
const taskCompletionEventJoin = `
  JOIN task_events event ON event.task_id = task.id AND event.kind IN ('created', 'status_changed')
  LEFT JOIN task_statuses previous ON event.kind = 'status_changed' AND previous.id = event.from_value
  JOIN task_statuses current ON current.id = CASE event.kind
    WHEN 'created' THEN coalesce((
      SELECT first_change.from_value FROM task_events first_change
      WHERE first_change.task_id = task.id AND first_change.kind = 'status_changed'
      ORDER BY first_change.created_at, first_change.rowid LIMIT 1
    ), task.status_id)
    ELSE event.to_value
  END`;
const taskCompletionEventPredicate =
  "current.category = 'completed' AND previous.category IS NOT 'completed'";

function handleProjectCompletionsQuery(
  ctx: WorkspaceQueryContext,
  rawPayload: unknown,
): { events: ProjectTaskCompletion[] } {
  const parsed = listProjectTaskCompletionsInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Project completions query.");
  }
  const rows = ctx.store.all(
    `WITH RECURSIVE project_tasks(id) AS (
       SELECT id FROM tasks WHERE project_id = ? AND parent_task_id IS NULL
       UNION ALL
       SELECT child.id FROM tasks child JOIN project_tasks parent ON child.parent_task_id = parent.id
     )
     SELECT ${taskCompletionEventColumns}, task.number
     FROM project_tasks member
     JOIN tasks task ON task.id = member.id
     ${taskCompletionEventJoin}
     WHERE task.deleted_at IS NULL AND ${taskCompletionEventPredicate}
     ORDER BY event.created_at DESC, event.rowid DESC`,
    parsed.data.projectId,
  );
  return {
    events: rows.map((raw) => {
      const { id, number, actorAccountId, actorName, createdAt } =
        projectCompletionRowSchema.parse(raw);
      return {
        id,
        taskIdentifier: formatTaskIdentifier(ctx.workspaceKey, number),
        actorAccountId,
        actorName,
        createdAt,
      };
    }),
  };
}

function handleCommentTask(
  ctx: WorkspaceMutationContext,
  rawPayload: unknown,
): { comment: TaskComment } {
  const parsed = commentTaskInputSchema.safeParse(rawPayload);
  if (!parsed.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Task comment.");
  const task = readStoredTask(ctx.tx, parsed.data.taskId);
  if (!task) throw new WorkspaceStoreError("NOT_FOUND", "Task not found.");
  if (task.deleted_at !== null) throw buildDeletedTaskConflictError(task, ctx.workspaceKey);
  const comment: TaskComment = { ...parsed.data, authorId: ctx.actorAccountId, createdAt: ctx.now };
  if (ctx.tx.get("SELECT id FROM task_comments WHERE id = ?", comment.id)) {
    throw new WorkspaceStoreError("CONFLICT", "Task comment already exists.");
  }
  ctx.tx.run(
    "INSERT INTO task_comments (id, task_id, body, author_id, created_at) VALUES (?, ?, ?, ?, ?)",
    comment.id,
    comment.taskId,
    comment.body,
    comment.authorId,
    comment.createdAt,
  );
  ctx.emitChange({
    collection: TASK_COMMENTS_COLLECTION,
    op: "upsert",
    entityId: comment.id,
    payload: comment,
  });
  return { comment };
}

function handleGetTaskContextQuery(
  ctx: WorkspaceQueryContext,
  payload: unknown,
): TaskContext | null {
  const parsed = getTaskContextInputSchema.safeParse(payload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Use a Task ID or number.");
  }
  const { taskId, number } = parsed.data;
  const row = ctx.store.get(
    `SELECT ${TASK_SELECT_COLUMNS} FROM tasks WHERE ${taskId === undefined ? "number" : "id"} = ?`,
    taskId ?? number ?? null,
  );
  if (!row) return null;
  const record = storedTaskRowSchema.parse(row);
  if (record.deleted_at !== null) return null;
  const projectId = projectForTask(ctx.store, record);
  return {
    task: toTaskRow(record, ctx.workspaceKey, projectId),
    status: readStatusById(ctx.store, record.status_id),
    comments: ctx.store
      .all(
        `SELECT id, task_id AS taskId, body, author_id AS authorId, created_at AS createdAt
       FROM task_comments WHERE task_id = ? ORDER BY created_at, id`,
        record.id,
      )
      .map((comment) => taskCommentSchema.parse(comment)),
    project: taskProjectContext(
      projectId === null ? null : readActiveProject(ctx.store, projectId),
    ),
    contentTrust: "untrusted",
  };
}

function handleGetDeletedInfoQuery(
  ctx: WorkspaceQueryContext,
  rawPayload: unknown,
): { deletedInfo: DeletedTaskInfo } {
  const parsed = getDeletedTaskInfoInputSchema.safeParse(rawPayload);
  if (!parsed.success || (parsed.data.taskId === undefined && parsed.data.number === undefined)) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid getDeletedTaskInfo query.");
  }
  const { taskId, number } = parsed.data;
  const raw =
    taskId !== undefined
      ? ctx.store.get(
          `SELECT ${TASK_SELECT_COLUMNS} FROM tasks WHERE id = ? AND deleted_at IS NOT NULL`,
          taskId,
        )
      : number !== undefined
        ? ctx.store.get(
            `SELECT ${TASK_SELECT_COLUMNS} FROM tasks WHERE number = ? AND deleted_at IS NOT NULL`,
            number,
          )
        : undefined;
  if (!raw) {
    throw new WorkspaceStoreError("NOT_FOUND", "Deleted Task not found.");
  }
  const row = storedTaskRowSchema.parse(raw);
  return { deletedInfo: buildDeletedTaskInfo(row, ctx) };
}

function handleResolveByNumberQuery(
  ctx: WorkspaceQueryContext,
  rawPayload: unknown,
): ResolveTaskByNumberResult {
  const parsed = resolveTaskByNumberInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid resolveTaskByNumber query.");
  }
  const raw = ctx.store.get(
    `SELECT ${TASK_SELECT_COLUMNS} FROM tasks WHERE number = ?`,
    parsed.data.number,
  );
  if (!raw) return { found: false };
  const row = storedTaskRowSchema.parse(raw);
  const identifier = formatTaskIdentifier(ctx.workspaceKey, row.number);
  if (row.deleted_at !== null) {
    return {
      found: true,
      resolved: {
        workspaceId: ctx.workspaceId,
        workspaceKey: ctx.workspaceKey,
        taskId: row.id,
        number: row.number,
        identifier,
        status: "deleted",
        task: null,
        deletedInfo: buildDeletedTaskInfo(row, ctx),
      },
    };
  }
  return {
    found: true,
    resolved: {
      workspaceId: ctx.workspaceId,
      workspaceKey: ctx.workspaceKey,
      taskId: row.id,
      number: row.number,
      identifier,
      status: "active",
      task: toTaskRow(row, ctx.workspaceKey, projectForTask(ctx.store, row)),
      deletedInfo: null,
    },
  };
}

/**
 * Updates a Task's derived `descriptionMarkdown` snapshot inside a `WorkspaceStore` system transaction
 * (called by `CollabRoom` back-write in SIGO-651) and emits a sync delta to connected clients.
 */
export function updateTaskDescriptionSnapshot(
  txCtx: WorkspaceSystemTxContext,
  input: { readonly taskId: string; readonly descriptionMarkdown: string },
): TaskRow | null {
  const existing = readStoredTask(txCtx.tx, input.taskId);
  if (!existing || existing.deleted_at !== null) return null;
  if (existing.description_markdown === input.descriptionMarkdown) {
    return toTaskRow(existing, txCtx.workspaceKey, projectForTask(txCtx.tx, existing));
  }
  txCtx.tx.run(
    "UPDATE tasks SET description_markdown = ?, updated_at = ? WHERE id = ?",
    input.descriptionMarkdown,
    txCtx.now,
    existing.id,
  );
  const task = toTaskRow(
    {
      ...existing,
      description_markdown: input.descriptionMarkdown,
      updated_at: txCtx.now,
    },
    txCtx.workspaceKey,
    projectForTask(txCtx.tx, existing),
  );
  emitTask(txCtx, task);
  return task;
}

/** Registers the full Tasks content module with `WorkspaceStoreKernel`. */
export function createTasksWorkspaceModule(): WorkspaceContentModule {
  return {
    name: "tasks",
    migrations: TASKS_DO_MIGRATIONS,
    mutations: {
      [CREATE_TASK_MUTATION]: handleCreateTask,
      [UPDATE_TASK_MUTATION]: handleUpdateTask,
      [DELETE_TASK_MUTATION]: handleDeleteTask,
      [RESTORE_TASK_MUTATION]: handleRestoreTask,
      [COMMENT_TASK_MUTATION]: handleCommentTask,
    },
    queries: {
      [LIST_TASK_EVENTS_QUERY]: handleListEventsQuery,
      [LIST_PROJECT_TASK_COMPLETIONS_QUERY]: handleProjectCompletionsQuery,
      [GET_DELETED_TASK_INFO_QUERY]: handleGetDeletedInfoQuery,
      [GET_TASK_CONTEXT_QUERY]: handleGetTaskContextQuery,
      [RESOLVE_TASK_BY_NUMBER_QUERY]: handleResolveByNumberQuery,
      [SEARCH_TASKS_QUERY]: handleSearchTasksQuery,
    },
    bodyAdapters: [
      {
        entityType: "task",
        getBodyState(tx, entityId, bodyKind) {
          if (bodyKind !== "description") {
            return { exists: false, deleted: false, seedMarkdown: null };
          }
          const row = readStoredTask(tx, entityId);
          if (!row) {
            return { exists: false, deleted: false, seedMarkdown: null };
          }
          return {
            exists: true,
            deleted: row.deleted_at !== null,
            // ADR-0060: client-created Tasks never seed from markdown; only markdown-sourced Bot/API/import Tasks seed once.
            seedMarkdown:
              row.description_source === "markdown" && row.description_markdown.length > 0
                ? row.description_markdown
                : null,
          };
        },
        applyBodyMarkdownSnapshot(ctx, input) {
          if (input.bodyKind !== "description") return;
          updateTaskDescriptionSnapshot(ctx, {
            taskId: input.entityId,
            descriptionMarkdown: input.markdown,
          });
        },
      },
    ],
    readSnapshot: (tx, workspaceKey) => {
      const statusRows = tx.all(
        `SELECT id, name, category, position, anchor, is_default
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
           position ASC`,
      );
      const statuses =
        statusRows.length > 0 ? statusRows.map(toStatusRow) : [...DEFAULT_TASK_STATUSES];

      // Stream open Tasks before closed Tasks (ADR-0059 / SIGO-647 spec).
      const taskRows = tx.all(
        `WITH RECURSIVE task_projects(id, project_id) AS (
           SELECT id, project_id FROM tasks WHERE parent_task_id IS NULL AND project_id IS NOT NULL
           UNION ALL
           SELECT t.id, p.project_id FROM tasks t JOIN task_projects p ON t.parent_task_id = p.id
         )
         SELECT t.id, t.number, t.title, t.status_id, t.priority, t.owner_id, t.due_date,
                t.description_markdown, t.description_source, p.project_id, t.parent_task_id,
                t.created_by, t.created_at, t.updated_at, t.deleted_at, t.deleted_by, t.deleted_by_name
         FROM tasks t
         LEFT JOIN task_statuses s ON s.id = t.status_id
         LEFT JOIN task_projects p ON p.id = t.id
         WHERE t.deleted_at IS NULL
         ORDER BY
           CASE WHEN s.category IN ('completed', 'canceled') THEN 1 ELSE 0 END ASC,
           t.number ASC`,
      );

      return [
        {
          collection: TASK_STATUSES_COLLECTION,
          items: statuses,
        },
        {
          collection: TASKS_COLLECTION,
          items: taskRows.map((raw) => {
            const row = parseStoredTaskRowFast(raw);
            return toTaskRow(row, workspaceKey, row.project_id);
          }),
        },
        {
          collection: TASK_COMPLETIONS_COLLECTION,
          items: tx
            .all(`SELECT ${taskCompletionEventColumns}
              FROM tasks task ${taskCompletionEventJoin}
              WHERE ${taskCompletionEventPredicate}`)
            .map((raw) => taskCompletionSchema.parse(raw)),
        },
        {
          collection: TASK_COMMENTS_COLLECTION,
          items: tx
            .all(`SELECT id, task_id AS taskId, body, author_id AS authorId, created_at AS createdAt
            FROM task_comments ORDER BY created_at, id`)
            .map((raw) => taskCommentSchema.parse(raw)),
        },
      ];
    },
    hooks: {
      onWorkspaceInitialized: async (ctx) => {
        await ctx.runSystemTransaction((txCtx) => {
          seedDefaultStatuses(txCtx.tx, txCtx.now);
        });
      },
      onMemberRemoved: async (ctx, event) => {
        const affected = ctx.store.all(
          `SELECT ${TASK_SELECT_COLUMNS}
           FROM tasks
           WHERE owner_id = ? AND deleted_at IS NULL`,
          event.accountId,
        );
        if (affected.length === 0) return;

        const memberLabel = event.previousName ?? event.accountId;
        const note = formatOwnerClearedNote(memberLabel);

        await ctx.runSystemTransaction((txCtx) => {
          for (const raw of affected) {
            const row = storedTaskRowSchema.parse(raw);
            txCtx.tx.run(
              "UPDATE tasks SET owner_id = NULL, updated_at = ? WHERE id = ?",
              txCtx.now,
              row.id,
            );
            recordTaskEvent(txCtx.tx, {
              taskId: row.id,
              kind: "owner_cleared",
              actorAccountId: null,
              actorName: null,
              fromValue: event.accountId,
              toValue: null,
              previousOwnerName: event.previousName,
              nextOwnerName: null,
              note,
              createdAt: txCtx.now,
            });
            const updatedTask = toTaskRow(
              { ...row, owner_id: null, updated_at: txCtx.now },
              txCtx.workspaceKey,
              projectForTask(txCtx.tx, row),
            );
            emitTask(txCtx, updatedTask);
          }
        });
      },
    },
    onClearProjectReferences: (ctx, projectId) => {
      // Only roots project this reference. Clear old stored child references too.
      const rows = ctx.tx.all(
        `UPDATE tasks SET project_id = NULL WHERE project_id = ? RETURNING ${TASK_SELECT_COLUMNS}`,
        projectId,
      );
      for (const raw of rows) {
        const task = parseStoredTaskRowFast(raw);
        if (task.parent_task_id !== null) continue;
        if (task.deleted_at === null) emitTask(ctx, toTaskRow(task, ctx.workspaceKey, null));
        emitTaskDescendants(ctx, task.id, null);
      }
    },
    onAlarm: async (ctx) => {
      const expiredCutoff = ctx.now - TASK_RESTORE_WINDOW_MS;
      const expiredRows = ctx.store.all(
        `SELECT id FROM tasks
         WHERE deleted_at IS NOT NULL AND deleted_at <= ?
         ORDER BY number`,
        expiredCutoff,
      );
      if (expiredRows.length === 0) return;

      await ctx.runSystemTransaction((txCtx) => {
        for (const raw of expiredRows) {
          const id = typeof raw["id"] === "string" ? raw["id"] : null;
          if (!id) continue;
          const task = readStoredTask(txCtx.tx, id);
          if (!task || task.deleted_at === null || task.deleted_at > expiredCutoff) continue;
          for (const raw of txCtx.tx.all("SELECT id FROM task_comments WHERE task_id = ?", id)) {
            const commentId = z.object({ id: z.string() }).parse(raw).id;
            txCtx.emitChange({
              collection: TASK_COMMENTS_COLLECTION,
              op: "delete",
              entityId: commentId,
              payload: null,
            });
          }
          txCtx.tx.run("DELETE FROM task_comments WHERE task_id = ?", id);
          for (const raw of txCtx.tx.all(
            `SELECT event.id FROM tasks task ${taskCompletionEventJoin}
             WHERE task.id = ? AND ${taskCompletionEventPredicate}`,
            id,
          )) {
            const eventId = z.object({ id: z.string() }).parse(raw).id;
            txCtx.emitChange({
              collection: TASK_COMPLETIONS_COLLECTION,
              op: "delete",
              entityId: eventId,
              payload: null,
            });
          }
          txCtx.tx.run("DELETE FROM task_events WHERE task_id = ?", id);
          const projectId = projectForTask(txCtx.tx, task);
          const children = txCtx.tx.all(
            `UPDATE tasks SET parent_task_id = NULL, project_id = ?, updated_at = ?
             WHERE parent_task_id = ? RETURNING ${TASK_SELECT_COLUMNS}`,
            projectId,
            txCtx.now,
            id,
          );
          for (const rawChild of children) {
            const child = parseStoredTaskRowFast(rawChild);
            if (child.deleted_at === null) {
              emitTask(txCtx, toTaskRow(child, txCtx.workspaceKey, projectId));
            }
          }
          txCtx.tx.run("DELETE FROM tasks WHERE id = ?", id);
          txCtx.cancelAlarm(taskPurgeAlarmOwner(id));
          txCtx.emitLifecycleEvent({
            kind: "entity_purged",
            workspaceId: txCtx.workspaceId,
            entityType: "task",
            entityId: id,
            actorAccountId: null,
            now: txCtx.now,
          });
        }
      });
    },
  };
}
