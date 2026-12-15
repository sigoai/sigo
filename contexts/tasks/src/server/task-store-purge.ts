import type { WorkspaceHookContext, WorkspaceSystemTxContext } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  TASK_COMMENTS_COLLECTION,
  TASK_COMPLETIONS_COLLECTION,
  TASK_RESTORE_WINDOW_MS,
} from "../contract.ts";
import { readTaskDeletionSnapshot } from "./task-parent-recovery.ts";
import { taskCompletionEventJoin, taskCompletionEventPredicate } from "./task-store-queries.ts";
import { taskPurgeAlarmOwner } from "./task-store-schema.ts";

const idSchema = z.object({ id: z.string() });

function purgeTaskBatch(ctx: WorkspaceSystemTxContext, rootId: string) {
  const projectId = readTaskDeletionSnapshot(ctx.tx, rootId)?.project_id ?? null;
  const rows = ctx.tx.all(
    "SELECT id FROM tasks WHERE delete_root_id = ? AND deleted_at IS NOT NULL ORDER BY number",
    rootId,
  );
  ctx.tx.run(
    `INSERT INTO task_purged_ids (id, number, project_id)
     SELECT id, number, ? FROM tasks WHERE delete_root_id = ? AND deleted_at IS NOT NULL`,
    projectId,
    rootId,
  );

  for (const row of rows) {
    const { id } = idSchema.parse(row);
    const comments = ctx.tx.all("SELECT id FROM task_comments WHERE task_id = ?", id);
    for (const comment of comments) {
      ctx.emitChange({
        collection: TASK_COMMENTS_COLLECTION,
        op: "delete",
        entityId: idSchema.parse(comment).id,
        payload: null,
      });
    }
    for (const event of ctx.tx.all(
      `SELECT event.id FROM tasks task ${taskCompletionEventJoin}
       WHERE task.id = ? AND ${taskCompletionEventPredicate}`,
      id,
    )) {
      ctx.emitChange({
        collection: TASK_COMPLETIONS_COLLECTION,
        op: "delete",
        entityId: idSchema.parse(event).id,
        payload: null,
      });
    }
    ctx.tx.run("DELETE FROM task_events WHERE task_id = ?", id);
    ctx.emitLifecycleEvent({
      kind: "entity_purged",
      workspaceId: ctx.workspaceId,
      entityType: "task",
      entityId: id,
      actorAccountId: null,
      now: ctx.now,
    });
    ctx.cancelAlarm(taskPurgeAlarmOwner(id));
  }
  ctx.tx.run("DELETE FROM tasks WHERE delete_root_id = ? AND deleted_at IS NOT NULL", rootId);
}

export async function purgeExpiredTaskBatches(ctx: WorkspaceHookContext): Promise<void> {
  await ctx.runSystemTransaction((system) => {
    const expiredRoots = system.tx.all(
      "SELECT id FROM tasks WHERE delete_root_id = id AND deleted_at <= ? ORDER BY number",
      system.now - TASK_RESTORE_WINDOW_MS,
    );
    for (const row of expiredRoots) purgeTaskBatch(system, idSchema.parse(row).id);
  });
}
