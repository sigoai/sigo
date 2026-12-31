import type { SqliteExecutor } from "@sigo/sqlite-store";
import {
  WorkspaceStoreError,
  type WorkspaceMutationContext,
  type WorkspaceSystemTxContext,
} from "@sigo/workspaces/server";
import { z } from "zod";

import {
  TASK_RELATIONS_COLLECTION,
  TASK_RELATION_PHRASES,
  createBlockerRule,
  formatTaskIdentifier,
  taskRelationRowSchema,
  type TaskRelation,
  type TaskRelationKind,
  type TaskRelationRow,
} from "../contract.ts";
import { readTaskStatuses } from "./task-status-records.ts";
import { parseDelivery, readStoredTask, type StoredTaskRow } from "./task-store-schema.ts";

// Stored Task relations and the rules that a write checks in its own transaction (ADR-0132).

const storedRelationSchema: z.ZodObject<
  typeof taskRelationRowSchema.shape & { operationId: z.ZodString }
> = taskRelationRowSchema.extend({ operationId: z.string() });
export type StoredTaskRelation = z.infer<typeof storedRelationSchema>;

const COLUMNS = `id, kind, task_id AS taskId, related_task_id AS relatedTaskId,
  operation_id AS operationId, created_by AS createdBy, created_at AS createdAt`;

export function toRelationRow(relation: StoredTaskRelation): TaskRelationRow {
  return taskRelationRowSchema.parse(relation);
}

/** Relations of deleted Tasks too: they count again once the Task is restored. */
export function readTaskRelations(tx: SqliteExecutor): TaskRelationRow[] {
  return tx
    .all(`SELECT ${COLUMNS} FROM task_relations ORDER BY created_at, id`)
    .map((raw) => taskRelationRowSchema.parse(raw));
}

export function readTaskRelation(tx: SqliteExecutor, id: string): StoredTaskRelation | null {
  const raw = tx.get(`SELECT ${COLUMNS} FROM task_relations WHERE id = ?`, id);
  return raw ? storedRelationSchema.parse(raw) : null;
}

export function readDuplicateRelation(
  tx: SqliteExecutor,
  taskId: string,
): StoredTaskRelation | null {
  const raw = tx.get(
    `SELECT ${COLUMNS} FROM task_relations WHERE kind = 'duplicate_of' AND task_id = ?`,
    taskId,
  );
  return raw ? storedRelationSchema.parse(raw) : null;
}

export function insertTaskRelation(
  ctx: WorkspaceMutationContext,
  relation: TaskRelation,
  id: string,
): TaskRelationRow {
  const row = { ...relation, id, createdBy: ctx.actorAccountId, createdAt: ctx.now };
  ctx.tx.run(
    `INSERT INTO task_relations
       (id, kind, task_id, related_task_id, operation_id, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    row.id,
    row.kind,
    row.taskId,
    row.relatedTaskId,
    ctx.mutationId,
    row.createdBy,
    row.createdAt,
  );
  ctx.emitChange({
    collection: TASK_RELATIONS_COLLECTION,
    op: "upsert",
    entityId: row.id,
    payload: row,
  });
  return row;
}

export function deleteTaskRelation(
  ctx: Pick<WorkspaceSystemTxContext, "tx" | "emitChange">,
  id: string,
): void {
  ctx.tx.run("DELETE FROM task_relations WHERE id = ?", id);
  ctx.emitChange({
    collection: TASK_RELATIONS_COLLECTION,
    op: "delete",
    entityId: id,
    payload: null,
  });
}

/** Before a permanent deletion, because a cascade would not reach the replicas. */
export function purgeTaskRelations(
  ctx: Pick<WorkspaceSystemTxContext, "tx" | "emitChange">,
  taskId: string,
): void {
  for (const raw of ctx.tx.all(
    "SELECT id FROM task_relations WHERE task_id = ? OR related_task_id = ?",
    taskId,
    taskId,
  )) {
    deleteTaskRelation(ctx, z.object({ id: z.string() }).parse(raw).id);
  }
}

function identifierOf(ctx: WorkspaceMutationContext, taskId: string): string {
  const task = readStoredTask(ctx.tx, taskId);
  return task ? formatTaskIdentifier(ctx.workspaceKey, task.number) : "A deleted Task";
}

/** Walks along one kind, over deleted Tasks too, so that restoring one can never close a circle. */
function leadsTo(
  tx: SqliteExecutor,
  kind: TaskRelationKind,
  fromTaskId: string,
  toTaskId: string,
): boolean {
  return (
    tx.get(
      `WITH RECURSIVE reached(id) AS (
         SELECT ?
         UNION
         SELECT r.related_task_id FROM task_relations r JOIN reached ON r.task_id = reached.id
         WHERE r.kind = ?
       )
       SELECT 1 FROM reached WHERE id = ?`,
      fromTaskId,
      kind,
      toTaskId,
    ) !== undefined
  );
}

/** Refuses a relation that would close a circle. */
export function assertNoRelationCycle(
  ctx: WorkspaceMutationContext,
  { kind, taskId, relatedTaskId }: TaskRelation,
): void {
  if (kind === "related_to" || !leadsTo(ctx.tx, kind, relatedTaskId, taskId)) return;
  const task = identifierOf(ctx, taskId);
  const related = identifierOf(ctx, relatedTaskId);
  throw new WorkspaceStoreError(
    "CONFLICT",
    kind === "blocked_by"
      ? `${related} already waits for ${task}, so ${task} cannot wait for it.`
      : `${related} is already a duplicate of ${task}.`,
    { reason: "task_relation_cycle", taskId, relatedTaskId },
  );
}

const relatedInTreeSchema = taskRelationRowSchema.pick({
  kind: true,
  taskId: true,
  relatedTaskId: true,
});

/**
 * Refuses a tree in which `taskId`, or anything below it, has a relation with one of its ancestors.
 * Deleted Tasks count, because they come back to the same place.
 */
export function assertNoRelationInTree(ctx: WorkspaceMutationContext, taskId: string): void {
  const raw = ctx.tx.get(
    `WITH RECURSIVE
       below(id) AS (
         SELECT ?
         UNION
         SELECT t.id FROM tasks t JOIN below ON t.parent_task_id = below.id
       ),
       above(id) AS (
         SELECT parent_task_id FROM tasks WHERE id = ? AND parent_task_id IS NOT NULL
         UNION
         SELECT t.parent_task_id FROM tasks t JOIN above ON t.id = above.id
         WHERE t.parent_task_id IS NOT NULL
       )
     SELECT kind, task_id AS taskId, related_task_id AS relatedTaskId FROM task_relations
     WHERE (task_id IN below AND related_task_id IN above)
        OR (task_id IN above AND related_task_id IN below)
     LIMIT 1`,
    taskId,
    taskId,
  );
  if (!raw) return;
  const relation = relatedInTreeSchema.parse(raw);
  const phrase = TASK_RELATION_PHRASES[relation.kind];
  throw new WorkspaceStoreError(
    "CONFLICT",
    `${identifierOf(ctx, relation.taskId)} is ${phrase} ${identifierOf(ctx, relation.relatedTaskId)}, so one cannot be part of the other. Remove that relation first.`,
    { reason: "task_relation_in_tree", ...relation },
  );
}

/** The Tasks that still hold `taskId`, in the order in which they were set. */
export function readOpenBlockers(tx: SqliteExecutor, taskId: string): StoredTaskRow[] {
  const blockerIds = tx
    .all(
      `SELECT related_task_id AS id FROM task_relations
       WHERE kind = 'blocked_by' AND task_id = ? ORDER BY created_at, id`,
      taskId,
    )
    .map((raw) => z.object({ id: z.string() }).parse(raw).id);
  if (blockerIds.length === 0) return [];
  const live = new Map<string, StoredTaskRow | null>();
  const readLive = (id: string) => {
    let task = live.get(id);
    if (task === undefined) {
      const stored = readStoredTask(tx, id);
      task = stored?.deleted_at === null ? stored : null;
      live.set(id, task);
    }
    return task;
  };
  const openBlockers = createBlockerRule(readTaskStatuses(tx), (id) => {
    const task = readLive(id);
    return task
      ? {
          id: task.id,
          parentTaskId: task.parent_task_id,
          statusId: task.status_id,
          delivery: parseDelivery(task.delivery_json),
        }
      : undefined;
  });
  return openBlockers(taskId, blockerIds).flatMap((id) => readLive(id) ?? []);
}
