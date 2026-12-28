import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  TASK_COMMENTS_COLLECTION,
  TASKS_COLLECTION,
  canRestoreTask,
  commentTaskInputSchema,
  deleteTaskInputSchema,
  restoreTaskInputSchema,
  taskRestoreDeadline,
  type DeleteTaskResult,
  type RestoreTaskResult,
  type TaskComment,
} from "../contract.ts";
import { invalidateTaskLabelWrites } from "./task-label-writes.ts";
import {
  readTaskDeletionSnapshot,
  recordTaskParentRecovery,
  taskRecoveryFromProject,
} from "./task-parent-recovery.ts";
import {
  buildDeletedTaskConflictError,
  cancelTaskWork,
  emitTask,
  projectForTask,
  recordTaskEvent,
} from "./task-store-records.ts";
import {
  TASK_SELECT_COLUMNS,
  parseStoredTaskRowFast,
  readStoredTask,
  taskPurgeAlarmOwner,
  toTaskRow,
} from "./task-store-schema.ts";

function recordDeletionLifecycle(
  ctx: WorkspaceMutationContext,
  taskId: string,
  kind: "deleted" | "restored",
): void {
  recordTaskEvent(ctx, {
    taskId,
    kind,
    actorAccountId: ctx.actorAccountId,
    actorName: ctx.actorName,
    fromValue: null,
    toValue: null,
    note: null,
    createdAt: ctx.now,
  });
  ctx.emitLifecycleEvent({
    kind: kind === "deleted" ? "entity_deleted" : "entity_restored",
    workspaceId: ctx.workspaceId,
    entityType: "task",
    entityId: taskId,
    actorAccountId: ctx.actorAccountId,
    now: ctx.now,
  });
}

export function handleDeleteTask(
  ctx: WorkspaceMutationContext,
  rawPayload: unknown,
  restrictToTaskIds?: ReadonlySet<string>,
): DeleteTaskResult {
  const parsed = deleteTaskInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid delete task input.");
  }
  const root = readStoredTask(ctx.tx, parsed.data.id);
  if (!root) throw new WorkspaceStoreError("NOT_FOUND", "Task not found.");
  if (root.deleted_at !== null) throw buildDeletedTaskConflictError(root, ctx.workspaceKey);

  const descendants = z.array(z.object({ id: z.string(), work_json: z.string().nullable() })).parse(
    ctx.tx.all(
      `WITH RECURSIVE subtree(id) AS (
       SELECT ?
       UNION
       SELECT child.id FROM tasks child JOIN subtree parent ON child.parent_task_id = parent.id
       WHERE child.deleted_at IS NULL
     )
     SELECT tasks.id, tasks.work_json FROM tasks JOIN subtree USING (id)
     WHERE tasks.id != ? ORDER BY tasks.number`,
      root.id,
      root.id,
    ),
  );
  if (descendants.length > 0 && parsed.data.subtree !== true) {
    throw new WorkspaceStoreError(
      "INVALID_MUTATION",
      "This Task has sub-tasks. Upgrade Sigo and retry the deletion.",
      { reason: "task_subtree_delete_required" },
    );
  }
  const subtree = [root, ...descendants];
  const deletedTaskIds = subtree.map(({ id }) => id);
  if (restrictToTaskIds && deletedTaskIds.some((id) => !restrictToTaskIds.has(id))) {
    throw new WorkspaceStoreError(
      "CONFLICT",
      "Could not undo. The batch contains new sub-tasks. Nothing was changed.",
    );
  }
  const parent = root.parent_task_id === null ? null : readStoredTask(ctx.tx, root.parent_task_id);
  ctx.tx.run(
    `INSERT INTO task_deletion_recovery (root_id, mutation_id, parent_number, project_id)
     VALUES (?, ?, ?, ?)`,
    root.id,
    ctx.mutationId,
    parent?.number ?? null,
    projectForTask(ctx.tx, root),
  );

  for (const { id, work_json } of subtree) {
    cancelTaskWork(ctx, id, work_json);
    ctx.tx.run(
      `UPDATE tasks SET deleted_at = ?, delete_root_id = ?, position_operation_id = NULL, work_json = NULL,
        deleted_by = ?, deleted_by_name = ?, updated_at = ? WHERE id = ?`,
      ctx.now,
      root.id,
      ctx.actorAccountId,
      ctx.actorName ?? ctx.actorAccountId,
      ctx.now,
      id,
    );
    invalidateTaskLabelWrites(ctx, id);
    recordDeletionLifecycle(ctx, id, "deleted");
    ctx.emitChange({ collection: TASKS_COLLECTION, op: "delete", entityId: id, payload: null });
  }

  const restoreDeadline = taskRestoreDeadline(ctx.now);
  ctx.scheduleAlarm(taskPurgeAlarmOwner(root.id), restoreDeadline);
  return { deleted: true, deletedAt: ctx.now, restoreDeadline, deletedTaskIds };
}

export function handleRestoreTask(
  ctx: WorkspaceMutationContext,
  rawPayload: unknown,
): RestoreTaskResult {
  const parsed = restoreTaskInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid restore task input.");
  }
  const root = readStoredTask(ctx.tx, parsed.data.id);
  if (!root) throw new WorkspaceStoreError("NOT_FOUND", "Task not found.");
  if (root.deleted_at === null) {
    throw new WorkspaceStoreError("CONFLICT", "Task is not deleted.");
  }
  if (root.delete_root_id !== root.id) {
    throw new WorkspaceStoreError(
      "CONFLICT",
      "Restore the Task that was deleted with this sub-task.",
      {
        reason: "restore_deletion_root",
        rootTaskId: root.delete_root_id,
      },
    );
  }
  if (ctx.now >= taskRestoreDeadline(root.deleted_at)) {
    throw new WorkspaceStoreError("CONFLICT", "Task restore window has expired.", {
      reason: "restore_expired",
    });
  }
  if (
    !canRestoreTask({
      actorAccountId: ctx.actorAccountId,
      actorRole: ctx.actorRole,
      deletedBy: root.deleted_by,
      deletedAt: root.deleted_at,
      now: ctx.now,
    })
  ) {
    throw new WorkspaceStoreError(
      "FORBIDDEN",
      "Only the person who deleted this Task or the Workspace Owner can restore it.",
      { reason: "restore_forbidden" },
    );
  }

  const snapshot = readTaskDeletionSnapshot(ctx.tx, root.id);
  if (
    parsed.data.expectedDeleteMutationId !== undefined &&
    parsed.data.expectedDeleteMutationId !== snapshot?.mutation_id
  ) {
    throw new WorkspaceStoreError(
      "CONFLICT",
      "Could not undo because this Task was deleted again.",
      {
        reason: "task_delete_undo_conflict",
      },
    );
  }
  const parent = root.parent_task_id === null ? null : readStoredTask(ctx.tx, root.parent_task_id);
  const recovery =
    root.parent_task_id === null || (parent && parent.deleted_at === null)
      ? null
      : taskRecoveryFromProject(
          ctx,
          parent?.number ?? snapshot?.parent_number ?? null,
          parent === null,
          snapshot?.project_id ?? null,
        );

  if (recovery) {
    ctx.tx.run(
      "UPDATE tasks SET parent_task_id = NULL, sub_task_order_key = NULL, project_id = ? WHERE id = ?",
      recovery.projectId,
      root.id,
    );
  }
  const projectId = recovery ? recovery.projectId : projectForTask(ctx.tx, root);
  const restoredRows = ctx.tx.all(
    `UPDATE tasks SET deleted_at = NULL, delete_root_id = NULL, deleted_by = NULL,
        deleted_by_name = NULL, updated_at = ? WHERE delete_root_id = ? AND deleted_at IS NOT NULL
     RETURNING ${TASK_SELECT_COLUMNS}`,
    ctx.now,
    root.id,
  );
  ctx.tx.run("DELETE FROM task_deletion_recovery WHERE root_id = ?", root.id);
  ctx.cancelAlarm(taskPurgeAlarmOwner(root.id));

  const restoredRoot = toTaskRow(
    {
      ...root,
      deleted_at: null,
      deleted_by: null,
      updated_at: ctx.now,
      ...(recovery && { parent_task_id: null, sub_task_order_key: null }),
    },
    ctx.workspaceKey,
    projectId,
  );
  emitTask(ctx, restoredRoot);
  recordDeletionLifecycle(ctx, root.id, "restored");
  if (recovery && root.parent_task_id !== null && restoredRoot.identifier !== null) {
    recordTaskParentRecovery(
      ctx,
      root.id,
      restoredRoot.identifier,
      root.parent_task_id,
      recovery,
      "restored",
    );
  }
  for (const raw of restoredRows) {
    const row = parseStoredTaskRowFast(raw);
    if (row.id === root.id) continue;
    emitTask(ctx, toTaskRow(row, ctx.workspaceKey, projectId));
    recordDeletionLifecycle(ctx, row.id, "restored");
  }

  return { task: restoredRoot, ...(recovery && { recovery }) };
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
