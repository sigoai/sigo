import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";

import {
  TASK_COMMENTS_COLLECTION,
  TASKS_COLLECTION,
  canRestoreTask,
  commentTaskInputSchema,
  deleteTaskInputSchema,
  restoreTaskInputSchema,
  taskRestoreDeadline,
  type TaskComment,
  type TaskRow,
} from "../contract.ts";
import {
  buildDeletedTaskConflictError,
  emitTask,
  projectForTask,
  recordTaskEvent,
} from "./task-store-records.ts";
import {
  readStoredTask,
  taskPurgeAlarmOwner,
  toTaskRow,
  type StoredTaskRow,
} from "./task-store-schema.ts";

// Task delete, restore, and comment mutations (SIGO-652, Decision 0124).

export function handleDeleteTask(
  ctx: WorkspaceMutationContext,
  rawPayload: unknown,
): { deleted: true; deletedAt: number; restoreDeadline: number } {
  const parsed = deleteTaskInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid delete task input.");
  }
  if (parsed.data.subtree) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Subtree deletion is not available.");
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
     SET deleted_at = ?, delete_root_id = id, position_operation_id = NULL,
         deleted_by = ?, deleted_by_name = ?, updated_at = ?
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

export function handleRestoreTask(
  ctx: WorkspaceMutationContext,
  rawPayload: unknown,
): { task: TaskRow } {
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
     SET deleted_at = NULL, delete_root_id = NULL, deleted_by = NULL, deleted_by_name = NULL,
         updated_at = ?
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
    delete_root_id: null,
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

export function handleCommentTask(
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
