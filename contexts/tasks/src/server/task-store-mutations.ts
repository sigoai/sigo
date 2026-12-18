import { redactExplainerMentionMarkdown } from "@sigo/collab/schema";
import {
  WorkspaceStoreError,
  readActiveProject,
  startProjectForTask,
  type WorkspaceMutationContext,
} from "@sigo/workspaces/server";

import {
  MARKED_ACCEPTED_WITHOUT_REVIEW_NOTE,
  createTaskInputSchema,
  formatTaskIdentifier,
  resolveSubTaskDefaults,
  type CreateTaskInput,
  type CreateTaskResult,
  type TaskEventKind,
  type TaskRow,
  type UpdateTaskInput,
  type TaskStatusRow,
} from "../contract.ts";
import {
  applyTaskLabelDiff,
  assignNewTaskLabels,
  type TaskLabelWriteOptions,
} from "./task-label-assignments.ts";
import { recordTaskParentRecovery, resolveTaskParentRecovery } from "./task-parent-recovery.ts";
import { recordTaskFieldWrite } from "./task-status-writes.ts";
import { taskInsertionKeys } from "./task-store-position.ts";
import {
  assertActiveProject,
  assertValidOwner,
  buildDeletedTaskConflictError,
  emitTask,
  emitTaskCompletion,
  emitTaskDescendants,
  projectForTask,
  projectFromParent,
  recordParentChange,
  recordTaskEvent,
} from "./task-store-records.ts";
import {
  TASK_NUMBER_COUNTER,
  ensureStatusesPresent,
  readStatusById,
  readTaskStatusRoleStatusId,
  readStoredTask,
  toTaskRow,
  type StoredTaskRow,
} from "./task-store-schema.ts";

// Task create and update mutations (SIGO-652, ADR-0059, ADR-0060).

export function handleCreateTask(
  ctx: WorkspaceMutationContext,
  rawPayload: unknown,
): CreateTaskResult {
  const parsed = createTaskInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid create task input.");
  }
  return createTask(ctx, parsed.data);
}

export function createTask(
  ctx: WorkspaceMutationContext,
  input: CreateTaskInput,
): CreateTaskResult {
  ensureStatusesPresent(ctx.tx, ctx.now);
  const existing = ctx.tx.get("SELECT id FROM tasks WHERE id = ?", input.id);
  if (existing || ctx.tx.get("SELECT id FROM task_purged_ids WHERE id = ?", input.id)) {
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
    descriptionSource === "markdown"
      ? redactExplainerMentionMarkdown(input.descriptionMarkdown ?? "")
      : "";

  const requestedParent = input.parentTaskId ?? null;
  if (requestedParent === input.id) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "A Task cannot be its own parent.");
  }
  const recovery =
    requestedParent === null
      ? null
      : resolveTaskParentRecovery(ctx, requestedParent, input.parentRecovery);
  const parentTaskId = recovery ? null : requestedParent;

  const statusId = input.statusId ?? readTaskStatusRoleStatusId(ctx.tx, "new_task");
  if (statusId === null) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "No Task status holds the new_task role.");
  }
  const status = readStatusById(ctx.tx, statusId);
  if (!status) {
    throw new WorkspaceStoreError("INVALID_MUTATION", `Unknown Task status: ${statusId}`);
  }

  const dueDate = input.dueDate ?? null;
  const projectId = recovery
    ? recovery.projectId
    : parentTaskId === null
      ? (input.projectId ?? null)
      : projectFromParent(ctx.tx, input.id, parentTaskId, input.projectId);
  if (parentTaskId === null && !recovery) assertActiveProject(ctx.tx, projectId);
  const parent =
    parentTaskId !== null && (input.priority === undefined || input.ownerId === undefined)
      ? readStoredTask(ctx.tx, parentTaskId)
      : null;
  const siblingOwnerIds =
    parent && input.ownerId === undefined
      ? ctx.tx
          .all(
            "SELECT DISTINCT owner_id FROM tasks WHERE parent_task_id = ? AND deleted_at IS NULL",
            parent.id,
          )
          .map((row) => (typeof row["owner_id"] === "string" ? row["owner_id"] : null))
      : [];
  const inherited = parent
    ? resolveSubTaskDefaults(
        { projectId, priority: parent.priority, ownerId: parent.owner_id },
        siblingOwnerIds,
        ctx.actorAccountId,
      )
    : undefined;
  const priority = input.priority ?? inherited?.priority ?? "none";
  const ownerId = input.ownerId === undefined ? (inherited?.ownerId ?? null) : input.ownerId;
  assertValidOwner(ctx, ownerId);

  const [sortKey = null] = taskInsertionKeys(
    ctx.tx,
    parentTaskId,
    new Set([input.id]),
    recovery ? undefined : input.beforeTaskId,
  );
  const number = ctx.nextCounter(TASK_NUMBER_COUNTER);
  const identifier = formatTaskIdentifier(ctx.workspaceKey, number);

  ctx.tx.run(
    `INSERT INTO tasks (
       id, number, title, status_id, priority, owner_id, due_date,
       description_markdown, description_source, project_id, parent_task_id, sort_key,
       created_by, created_at, updated_at, deleted_at, deleted_by, deleted_by_name
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)`,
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
    sortKey,
    ctx.actorAccountId,
    ctx.now,
    ctx.now,
  );

  const creationEventId = recordTaskEvent(ctx, {
    taskId: input.id,
    kind: "created",
    actorAccountId: ctx.actorAccountId,
    actorName: ctx.actorName,
    fromValue: null,
    toValue: input.title,
    note: null,
    createdAt: ctx.now,
  });

  if (recovery && requestedParent) {
    recordTaskParentRecovery(ctx, input.id, identifier, requestedParent, recovery, "created");
  } else {
    recordParentChange(ctx, input.id, null, parentTaskId);
  }

  const { labelIds, skippedLabels } = assignNewTaskLabels(ctx, input, identifier);
  const task: TaskRow = {
    id: input.id,
    number,
    identifier,
    title: input.title,
    statusId,
    priority,
    ownerId,
    dueDate,
    descriptionMarkdown,
    descriptionSource,
    projectId,
    parentTaskId,
    sortKey,
    labelIds,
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

  return { task, ...(recovery && { recovery }), ...(skippedLabels.length && { skippedLabels }) };
}

export function applyTaskUpdate(
  ctx: WorkspaceMutationContext,
  input: UpdateTaskInput,
  labels?: TaskLabelWriteOptions,
): TaskRow {
  const hasField =
    labels?.batch !== undefined ||
    input.title !== undefined ||
    input.statusId !== undefined ||
    input.priority !== undefined ||
    input.ownerId !== undefined ||
    input.dueDate !== undefined ||
    input.projectId !== undefined ||
    input.addLabelIds !== undefined ||
    input.removeLabelIds !== undefined;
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
  // Per-field LWW: only fields explicitly present in the patch overwrite existing columns.
  const nextTitle = input.title ?? existing.title;
  const nextStatusId = input.statusId ?? existing.status_id;
  const nextPriority = input.priority ?? existing.priority;
  const nextOwnerId = input.ownerId !== undefined ? input.ownerId : existing.owner_id;
  const nextDueDate = input.dueDate !== undefined ? input.dueDate : existing.due_date;
  const parentTaskId = existing.parent_task_id;
  const previousProjectId = projectForTask(ctx.tx, existing);
  let nextProjectId = previousProjectId;
  if (parentTaskId === null) {
    assertActiveProject(ctx.tx, input.projectId);
    if (input.projectId !== undefined) nextProjectId = input.projectId;
  } else if (input.projectId !== undefined) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "A sub-task follows its parent's Project.");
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
    const acceptedManually = nextStatusRow?.category === "completed";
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
  const taskBeforeUpdate = toTaskRow(existing, ctx.workspaceKey, previousProjectId);
  const changedLabelIds = applyTaskLabelDiff(
    ctx,
    { id: existing.id, identifier: formatTaskIdentifier(ctx.workspaceKey, existing.number) },
    taskBeforeUpdate.labelIds,
    input,
    labels,
  );
  if (events.length === 0 && changedLabelIds === null) {
    return taskBeforeUpdate;
  }

  ctx.tx.run(
    `UPDATE tasks
     SET title = ?, status_id = ?, priority = ?, owner_id = ?, due_date = ?,
         project_id = ?, updated_at = ?
     WHERE id = ?`,
    nextTitle,
    nextStatusId,
    nextPriority,
    nextOwnerId,
    nextDueDate,
    parentTaskId === null ? nextProjectId : null,
    ctx.now,
    existing.id,
  );

  if (nextStatusId !== existing.status_id)
    recordTaskFieldWrite(ctx, existing.id, "statusId", existing.status_id);
  if (nextPriority !== existing.priority)
    recordTaskFieldWrite(ctx, existing.id, "priority", existing.priority);
  if (nextOwnerId !== existing.owner_id)
    recordTaskFieldWrite(ctx, existing.id, "ownerId", existing.owner_id);

  const previousCategory = nextStatusRow && readStatusById(ctx.tx, existing.status_id)?.category;
  for (const ev of events) {
    const eventId = recordTaskEvent(ctx, {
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
    project_id: parentTaskId === null ? nextProjectId : null,
    updated_at: ctx.now,
    label_ids: changedLabelIds === null ? existing.label_ids : JSON.stringify(changedLabelIds),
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

  return task;
}
