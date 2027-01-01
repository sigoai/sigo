import type { CommentSubjects } from "@sigo/comments/server";
import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";

import { formatTaskIdentifier } from "../contract.ts";
import { emitTask, placementForTask, buildDeletedTaskConflictError } from "./task-store-records.ts";
import { readStoredTask, toTaskRow } from "./task-store-schema.ts";
export function requireLiveTask(
  ctx: WorkspaceMutationContext,
  taskId: string,
): { title: string; identifier: string } {
  const task = readStoredTask(ctx.tx, taskId);
  if (!task) throw new WorkspaceStoreError("NOT_FOUND", "Task not found.");
  if (task.deleted_at !== null) throw buildDeletedTaskConflictError(task, ctx.workspaceKey);
  return { title: task.title, identifier: formatTaskIdentifier(ctx.workspaceKey, task.number) };
}

/** Lets the open page of a Task read its Activity again: that follows the row of the Task. */
function announceTask(ctx: WorkspaceMutationContext, taskId: string): void {
  const task = readStoredTask(ctx.tx, taskId);
  if (!task || task.deleted_at !== null) return;
  emitTask(ctx, toTaskRow(task, ctx.workspaceKey, placementForTask(ctx.tx, task)));
}

export const taskCommentSubjects: CommentSubjects = {
  requireLive: (ctx, subject) => requireLiveTask(ctx, subject.id),
  started(ctx, subject) {
    ctx.tx.run(
      "UPDATE task_create_batch_items SET conflict = 'comment' WHERE task_id = ? AND conflict IS NULL",
      subject.id,
    );
  },
  taskExists: (ctx, id) => !!readStoredTask(ctx.tx, id),
  announceTask,
};
