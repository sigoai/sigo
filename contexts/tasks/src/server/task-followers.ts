import type { SqliteExecutor } from "@sigo/sqlite-store";
import type { WorkspaceMutationContext, WorkspaceSystemTxContext } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  TASK_FOLLOWERS_COLLECTION,
  taskFollowerId,
  taskFollowerSchema,
  type TaskFollower,
} from "../contract/task-followers.ts";

// Who follows a Task in `WorkspaceStore` (ADR-0112).

const accountSchema = z.object({ account_id: z.string() });

export function toFollower(taskId: string, accountId: string): TaskFollower {
  return { id: taskFollowerId(taskId, accountId), taskId, accountId };
}

/** Every follower of every Task, those of one Task beside each other. */
export function readTaskFollowers(tx: SqliteExecutor): TaskFollower[] {
  return tx
    .all(
      `SELECT task_id || ':' || account_id AS id, task_id AS taskId, account_id AS accountId
       FROM task_followers WHERE following = 1 ORDER BY task_id, account_id`,
    )
    .map((raw) => taskFollowerSchema.parse(raw));
}

/**
 * Makes somebody who has to do with a Task follow it, in the transaction that made it so. It changes
 * nothing for a person who stopped following it, or who is not in the Workspace.
 */
export function followTask(
  ctx: WorkspaceMutationContext,
  taskId: string,
  accountId: string | null,
): void {
  if (accountId === null || !ctx.getMember(accountId)) return;
  const added = ctx.tx.get(
    `INSERT INTO task_followers (task_id, account_id, following) VALUES (?, ?, 1)
     ON CONFLICT DO NOTHING RETURNING account_id`,
    taskId,
    accountId,
  );
  if (added) emitFollower(ctx, toFollower(taskId, accountId));
}

/** A person who leaves the Workspace follows nothing, and starts anew if they come back. */
export function forgetTaskFollower(ctx: WorkspaceSystemTxContext, accountId: string): void {
  const followed = ctx.tx.all(
    "SELECT task_id FROM task_followers WHERE account_id = ? AND following = 1",
    accountId,
  );
  ctx.tx.run("DELETE FROM task_followers WHERE account_id = ?", accountId);
  for (const raw of followed) {
    const { task_id: taskId } = z.object({ task_id: z.string() }).parse(raw);
    dropFollower(ctx, taskFollowerId(taskId, accountId));
  }
}

/** Tells every replica to drop the followers of a Task that is about to be purged. */
export function emitPurgedTaskFollowers(ctx: WorkspaceSystemTxContext, taskId: string): void {
  const rows = ctx.tx.all(
    "SELECT account_id FROM task_followers WHERE task_id = ? AND following = 1",
    taskId,
  );
  for (const raw of rows)
    dropFollower(ctx, taskFollowerId(taskId, accountSchema.parse(raw).account_id));
}

type Emitting = Pick<WorkspaceMutationContext, "emitChange">;

export function emitFollower(ctx: Emitting, follower: TaskFollower): void {
  ctx.emitChange({
    collection: TASK_FOLLOWERS_COLLECTION,
    op: "upsert",
    entityId: follower.id,
    payload: follower,
  });
}

export function dropFollower(ctx: Emitting, id: string): void {
  ctx.emitChange({
    collection: TASK_FOLLOWERS_COLLECTION,
    op: "delete",
    entityId: id,
    payload: null,
  });
}
