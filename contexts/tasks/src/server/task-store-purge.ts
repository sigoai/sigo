import type { WorkspaceHookContext, WorkspaceSystemTxContext } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  CREATE_MANY_TASKS_MUTATION,
  TASK_COMMENTS_COLLECTION,
  TASK_COMPLETIONS_COLLECTION,
  TASK_RESTORE_WINDOW_MS,
} from "../contract.ts";
import { pruneManualOrderReceipts } from "./task-manual-order-records.ts";
import { readTaskDeletionSnapshot } from "./task-parent-recovery.ts";
import { taskCompletionEventJoin, taskCompletionEventPredicate } from "./task-store-queries.ts";
import { taskPurgeAlarmOwner } from "./task-store-schema.ts";

const idSchema = z.object({ id: z.string() });
const batchSchema = idSchema.extend({ undone_mutation_id: z.string().nullable() });

function redactCreationBatches(ctx: WorkspaceSystemTxContext, rootId: string): void {
  const rows = ctx.tx.all(
    `SELECT b.id, b.undone_mutation_id FROM task_create_batches b
     WHERE b.purged = 0 AND b.id IN (
       SELECT i.batch_id FROM task_create_batch_items i JOIN tasks t ON t.id = i.task_id
       WHERE t.delete_root_id = ? AND t.deleted_at IS NOT NULL
       UNION
       SELECT c.batch_id FROM task_description_conversions c JOIN tasks t ON t.id = c.source_task_id
       WHERE t.delete_root_id = ? AND t.deleted_at IS NOT NULL
     )`,
    rootId,
    rootId,
  );
  for (const row of rows) {
    const { id, undone_mutation_id: undoneMutationId } = batchSchema.parse(row);
    const redacted = { operationId: id, tasks: [], purged: true };
    ctx.tx.run(
      "UPDATE task_create_batches SET result_json = ?, purged = 1 WHERE id = ?",
      JSON.stringify(redacted),
      id,
    );
    ctx.tx.run("UPDATE task_description_conversions SET source_json = '{}' WHERE batch_id = ?", id);
    ctx.tx.run("DELETE FROM task_create_batch_items WHERE batch_id = ?", id);
    ctx.redactMutationResult(CREATE_MANY_TASKS_MUTATION, id, redacted, undoneMutationId);
  }
}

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

  redactCreationBatches(ctx, rootId);
  ctx.tx.run(
    "DELETE FROM task_manual_order_operations WHERE EXISTS (SELECT 1 FROM json_each(positions_json) p JOIN tasks t ON t.id = json_extract(p.value, '$.id') WHERE t.delete_root_id = ? AND t.deleted_at IS NOT NULL)",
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
    pruneManualOrderReceipts(system.tx, system.now);
    const expiredRoots = system.tx.all(
      "SELECT id FROM tasks WHERE delete_root_id = id AND deleted_at <= ? ORDER BY number",
      system.now - TASK_RESTORE_WINDOW_MS,
    );
    for (const row of expiredRoots) purgeTaskBatch(system, idSchema.parse(row).id);
  });
}
