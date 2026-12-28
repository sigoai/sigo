import {
  WorkspaceStoreError,
  readActiveProject,
  startProjectForTask,
  type WorkspaceMutationContext,
} from "@sigo/workspaces/server";

import {
  MARKED_ACCEPTED_WITHOUT_REVIEW_NOTE,
  formatTaskIdentifier,
  type TaskEventKind,
  type TaskRow,
  type TaskStatusMoveNotice,
  type TaskStatusRow,
  type UpdateTaskInput,
} from "../contract.ts";
import { followTask } from "./task-followers.ts";
import { applyTaskLabelDiff, type TaskLabelWriteOptions } from "./task-label-assignments.ts";
import { resolveTaskStatusForTaskWrite, taskStatusMoveNotice } from "./task-status-resolution.ts";
import { recordTaskFieldWrite } from "./task-status-writes.ts";
import {
  assertActiveProject,
  assertValidOwner,
  buildDeletedTaskConflictError,
  emitTask,
  emitTaskCompletion,
  emitTaskDescendants,
  projectForTask,
  recordTaskEvent,
} from "./task-store-records.ts";
import {
  ensureStatusesPresent,
  readStatusById,
  readStoredTask,
  toTaskRow,
  type StoredTaskRow,
} from "./task-store-schema.ts";
import { announceTaskTitle, recordTaskChangeNews } from "./task-updates.ts";

// Task update mutation (SIGO-652, ADR-0059, ADR-0060).

export interface TaskUpdateWriteOptions extends TaskLabelWriteOptions {
  readonly statusMoves?: TaskStatusMoveNotice[] | undefined;
}

export function applyTaskUpdate(
  ctx: WorkspaceMutationContext,
  input: UpdateTaskInput,
  labels?: TaskUpdateWriteOptions,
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
  let resolvedStatusWrite: ReturnType<typeof resolveTaskStatusForTaskWrite>;
  if (input.statusId !== undefined) {
    resolvedStatusWrite = resolveTaskStatusForTaskWrite(ctx, input.statusId);
    if (!resolvedStatusWrite) {
      throw new WorkspaceStoreError("INVALID_MUTATION", `Unknown Task status: ${input.statusId}`);
    }
    nextStatusRow = resolvedStatusWrite.status;
  }
  if (input.ownerId !== undefined) {
    assertValidOwner(ctx, input.ownerId);
  }
  // Per-field LWW: only fields explicitly present in the patch overwrite existing columns.
  const nextTitle = input.title ?? existing.title;
  const nextStatusId =
    input.statusId !== undefined
      ? (resolvedStatusWrite?.status.id ?? input.statusId)
      : existing.status_id;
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
  if (resolvedStatusWrite?.move && labels?.statusMoves) {
    labels.statusMoves.push(taskStatusMoveNotice(ctx, taskBeforeUpdate, resolvedStatusWrite.move));
  }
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
  if (nextProjectId !== previousProjectId)
    recordTaskFieldWrite(ctx, existing.id, "projectId", previousProjectId);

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
  const ownerChanged = nextOwnerId !== existing.owner_id;
  if (ownerChanged) followTask(ctx, task.id, nextOwnerId);
  if (nextTitle !== existing.title) announceTaskTitle(ctx, task.id);
  recordTaskChangeNews(ctx, task.id, {
    ...(nextStatusId !== existing.status_id && {
      status: { from: existing.status_id, to: nextStatusId },
    }),
    ...(ownerChanged && { owner: { from: existing.owner_id, to: nextOwnerId } }),
  });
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
