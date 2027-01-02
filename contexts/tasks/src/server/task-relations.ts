import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  changeTaskRelationsInputSchema,
  formatTaskIdentifier,
  normalizeTaskRelation,
  taskRelationId,
  taskRelationRowSchema,
  taskRelationSide,
  type ChangeTaskRelationsResult,
  type TaskRelation,
  type TaskRelationRow,
  type TaskRelationsEventPayload,
} from "../contract.ts";
import {
  assertNoRelationCycle,
  deleteTaskRelation,
  insertTaskRelation,
  readDuplicateRelation,
  readTaskRelation,
  toRelationRow,
  type StoredTaskRelation,
} from "./task-relation-records.ts";
import { resolveTaskStatusForTaskWrite } from "./task-status-resolution.ts";
import { readTaskFieldWrite, restoreTaskFieldWrite } from "./task-status-writes.ts";
import { applyTaskUpdate } from "./task-store-mutations.ts";
import {
  buildDeletedTaskConflictError,
  emitTask,
  placementForTask,
  recordTaskEvent,
} from "./task-store-records.ts";
import { readStoredTask, readTaskStatusRoleStatusId, toTaskRow } from "./task-store-schema.ts";

// Sets and takes away relations between Tasks (ADR-0132, Design Decision 0072).

const receiptSchema = z.object({
  actor_id: z.string(),
  changes_json: z.string(),
  undone: z.number(),
});
const changesSchema = z.object({
  added: z.array(taskRelationRowSchema),
  removed: z.array(taskRelationRowSchema),
});

export function handleChangeTaskRelations(
  ctx: WorkspaceMutationContext,
  rawPayload: unknown,
): ChangeTaskRelationsResult {
  const parsed = changeTaskRelationsInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Task relation change.");
  }
  const input = parsed.data;
  if ("undoOperationId" in input) return undoChange(ctx, input.undoOperationId);
  const { add = [], remove = [] } = input;
  if (add.length + remove.length === 0) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Name at least one Task relation.");
  }
  const result = changeTaskRelations(ctx, { add, remove });
  ctx.tx.run(
    "INSERT INTO task_relation_operations (id, actor_id, changes_json) VALUES (?, ?, ?)",
    ctx.mutationId,
    ctx.actorAccountId,
    JSON.stringify({ added: result.added, removed: result.removed }),
  );
  return result;
}

function undoChange(ctx: WorkspaceMutationContext, operationId: string): ChangeTaskRelationsResult {
  const raw = ctx.tx.get("SELECT * FROM task_relation_operations WHERE id = ?", operationId);
  if (!raw) throw new WorkspaceStoreError("CONFLICT", "This change is no longer available.");
  const receipt = receiptSchema.parse(raw);
  if (receipt.actor_id !== ctx.actorAccountId) {
    throw new WorkspaceStoreError(
      "FORBIDDEN",
      "Only the person who changed the relations can undo it.",
    );
  }
  if (receipt.undone) throw new WorkspaceStoreError("CONFLICT", "This change was already undone.");
  const { added, removed } = changesSchema.parse(JSON.parse(receipt.changes_json));
  if (
    added.some(({ id }) => readTaskRelation(ctx.tx, id)?.operationId !== operationId) ||
    removed.some(({ id }) => readTaskRelation(ctx.tx, id) !== null)
  ) {
    throw new WorkspaceStoreError(
      "CONFLICT",
      "Could not undo. Someone changed these relations again. Nothing was changed.",
    );
  }
  const result = changeTaskRelations(ctx, { add: removed, remove: added });
  ctx.tx.run("UPDATE task_relation_operations SET undone = 1 WHERE id = ?", operationId);
  return result;
}

/** `newTaskIds` were created in this write, so their rows are on their way already. */
export function changeTaskRelations(
  ctx: WorkspaceMutationContext,
  change: { readonly add: readonly TaskRelation[]; readonly remove: readonly TaskRelation[] },
  newTaskIds: ReadonlySet<string> = new Set(),
): ChangeTaskRelationsResult {
  const added: TaskRelationRow[] = [];
  const removed: TaskRelationRow[] = [];
  const statusMoves: (() => void)[] = [];
  // Setting another original replaces the first in one step, so that the status does not move twice.
  const replaced = new Set(
    change.add.flatMap(({ kind, taskId }) => (kind === "duplicate_of" ? [taskId] : [])),
  );

  for (const relation of change.remove) {
    const row = readTaskRelation(ctx.tx, taskRelationId(relation));
    if (!row || (row.kind === "duplicate_of" && replaced.has(row.taskId))) continue;
    deleteTaskRelation(ctx, row.id);
    removed.push(toRelationRow(row));
    if (row.kind === "duplicate_of") statusMoves.push(() => moveBackFromDuplicate(ctx, row));
  }
  for (const input of change.add) {
    const relation = normalizeTaskRelation(input);
    const id = taskRelationId(relation);
    if (readTaskRelation(ctx.tx, id)) continue;
    assertCanRelate(ctx, relation);
    const previous =
      relation.kind === "duplicate_of" ? readDuplicateRelation(ctx.tx, relation.taskId) : null;
    if (previous) {
      deleteTaskRelation(ctx, previous.id);
      removed.push(toRelationRow(previous));
    }
    assertNoRelationCycle(ctx, relation);
    added.push(insertTaskRelation(ctx, relation, id));
    if (relation.kind === "duplicate_of")
      statusMoves.push(() => moveToDuplicate(ctx, relation.taskId, previous));
  }
  recordRelationChanges(ctx, { added, removed }, newTaskIds);
  for (const move of statusMoves) move();

  const duplicateIds = new Set(
    [...added, ...removed].flatMap(({ kind, taskId }) => (kind === "duplicate_of" ? taskId : [])),
  );
  const tasks = [...duplicateIds].flatMap((id) => {
    const task = readStoredTask(ctx.tx, id);
    return task?.deleted_at === null
      ? toTaskRow(task, ctx.workspaceKey, placementForTask(ctx.tx, task))
      : [];
  });
  return { operationId: ctx.mutationId, added, removed, tasks };
}

function assertCanRelate(ctx: WorkspaceMutationContext, relation: TaskRelation): void {
  const { taskId, relatedTaskId } = relation;
  if (taskId === relatedTaskId) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "A Task cannot have a relation with itself.");
  }
  for (const id of [taskId, relatedTaskId]) {
    const task = readStoredTask(ctx.tx, id);
    if (!task) throw new WorkspaceStoreError("NOT_FOUND", "Task not found.");
    if (task.deleted_at !== null) throw buildDeletedTaskConflictError(task, ctx.workspaceKey);
  }
  assertNotInOneLine(ctx, relation);
}

function assertNotInOneLine(ctx: WorkspaceMutationContext, relation: TaskRelation): void {
  const { taskId, relatedTaskId } = relation;
  for (const [below, above] of [
    [taskId, relatedTaskId],
    [relatedTaskId, taskId],
  ] as const) {
    const isAncestor = ctx.tx.get(
      `WITH RECURSIVE above(id) AS (
         SELECT parent_task_id FROM tasks WHERE id = ?
         UNION
         SELECT t.parent_task_id FROM tasks t JOIN above ON t.id = above.id
       )
       SELECT 1 FROM above WHERE id = ?`,
      below,
      above,
    );
    if (!isAncestor) continue;
    const [part, whole] = [below, above].map((id) => {
      const task = readStoredTask(ctx.tx, id);
      return task ? formatTaskIdentifier(ctx.workspaceKey, task.number) : id;
    });
    throw new WorkspaceStoreError(
      "CONFLICT",
      `${String(part)} is part of ${String(whole)} already, so they cannot have another relation.`,
      { reason: "task_relation_in_tree", ...relation },
    );
  }
}

function moveToDuplicate(
  ctx: WorkspaceMutationContext,
  taskId: string,
  replaced: StoredTaskRelation | null,
): void {
  const write = readTaskFieldWrite(ctx, taskId, "statusId");
  if (replaced && write?.operationId === replaced.operationId) {
    // The Task is in the status for duplicates already. Remember where it was before the first one.
    restoreTaskFieldWrite(ctx, taskId, "statusId", { ...write, operationId: ctx.mutationId });
    return;
  }
  const statusId = readTaskStatusRoleStatusId(ctx.tx, "duplicate");
  if (statusId !== null) applyTaskUpdate(ctx, { id: taskId, statusId });
}

/** A status that someone chose after the Task became a duplicate stays. */
function moveBackFromDuplicate(ctx: WorkspaceMutationContext, relation: StoredTaskRelation): void {
  const task = readStoredTask(ctx.tx, relation.taskId);
  if (!task || task.deleted_at !== null) return;
  const write = readTaskFieldWrite(ctx, relation.taskId, "statusId");
  if (write?.operationId !== relation.operationId || write.previousValue === null) return;
  const previous = resolveTaskStatusForTaskWrite(ctx, write.previousValue)?.status;
  if (previous) applyTaskUpdate(ctx, { id: task.id, statusId: previous.id });
}

/** One Activity line on each Task that a change touches. */
function recordRelationChanges(
  ctx: WorkspaceMutationContext,
  changes: Record<"added" | "removed", readonly TaskRelationRow[]>,
  newTaskIds: ReadonlySet<string>,
): void {
  const payloads = new Map<string, TaskRelationsEventPayload>();
  const describe = (
    relations: readonly TaskRelationRow[],
    key: keyof TaskRelationsEventPayload,
  ) => {
    for (const relation of relations) {
      for (const taskId of [relation.taskId, relation.relatedTaskId]) {
        const read = taskRelationSide(relation, taskId);
        const other = read && readStoredTask(ctx.tx, read.otherTaskId);
        if (!other) continue;
        const payload = payloads.get(taskId) ?? { addedRelations: [], removedRelations: [] };
        payloads.set(taskId, payload);
        payload[key].push({
          side: read.side,
          id: other.id,
          identifier: formatTaskIdentifier(ctx.workspaceKey, other.number),
          title: other.title,
        });
      }
    }
  };
  describe(changes.added, "addedRelations");
  describe(changes.removed, "removedRelations");

  for (const [taskId, payload] of payloads) {
    recordTaskEvent(ctx, {
      taskId,
      kind: "relations_changed",
      actorAccountId: ctx.actorAccountId,
      actorName: ctx.actorName,
      fromValue: null,
      toValue: ctx.mutationId,
      payload,
      note: null,
      createdAt: ctx.now,
    });
    if (newTaskIds.has(taskId)) continue;
    // An open page reads the Activity of a Task again when its row changes.
    ctx.tx.run("UPDATE tasks SET updated_at = ? WHERE id = ?", ctx.now, taskId);
    const task = readStoredTask(ctx.tx, taskId);
    if (task?.deleted_at !== null) continue;
    emitTask(ctx, toTaskRow(task, ctx.workspaceKey, placementForTask(ctx.tx, task)));
  }
}
