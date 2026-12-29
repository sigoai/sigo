import type { CommentSubjects } from "@sigo/comments/server";
import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";

import { formatTaskIdentifier } from "../contract.ts";
import { TASK_UPDATES_COLLECTION } from "../contract/task-updates.ts";
import { followTask } from "./task-followers.ts";
import { emitTask, projectForTask, buildDeletedTaskConflictError } from "./task-store-records.ts";
import { readStoredTask, toTaskRow } from "./task-store-schema.ts";
import { watchTaskUpdates, recordCommentNews, recordEditNews } from "./task-updates.ts";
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
  emitTask(ctx, toTaskRow(task, ctx.workspaceKey, projectForTask(ctx.tx, task)));
}

export const taskCommentSubjects: CommentSubjects = {
  requireLive: (ctx, subject) => requireLiveTask(ctx, subject.id),
  started(ctx, subject) {
    ctx.tx.run(
      "UPDATE task_create_batch_items SET conflict = 'comment' WHERE task_id = ? AND conflict IS NULL",
      subject.id,
    );
  },
  follow: (ctx, subject, id) => followTask(ctx, subject.id, id),
  watchUpdates: (ctx, subject) => watchTaskUpdates(ctx, subject.id),
  posted: recordCommentNews,
  edited: recordEditNews,
  updatesCollection: TASK_UPDATES_COLLECTION,
  taskExists: (ctx, id) => !!readStoredTask(ctx.tx, id),
  announceTask,
};
