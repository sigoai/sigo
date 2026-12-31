import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  taskBulkDeleteInputSchema,
  taskBulkInverseSchema,
  taskBulkPatchSchema,
  undoTaskBulkInputSchema,
  type TaskBulkDeleteResult,
  type TaskBulkField,
  type TaskBulkUpdateResult,
} from "../contract/task-bulk.ts";
import {
  TASK_UPDATE_MANY_LIMIT,
  type TaskBatchUpdateResult,
  type UpdateManyTasksInput,
} from "../contract/task-disposition.ts";
import { taskIdSchema, type TaskStatusMoveNotice } from "../contract/tasks.ts";
import { canBeTaskAssignee } from "../domain/permissions.ts";
import { resolveTaskStatusForTaskWrite } from "./task-status-resolution.ts";
import { readTaskFieldWrite } from "./task-status-writes.ts";
import { handleDeleteTask, handleRestoreTask } from "./task-store-deletion.ts";
import { createBatchUpdater } from "./task-store-mutations.ts";
import { readStoredTask, parseAssignee, storeAssignee } from "./task-store-schema.ts";

const inverseSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("update"), tasks: z.array(taskBulkInverseSchema) }),
  z.object({ kind: z.literal("delete"), roots: z.array(taskIdSchema) }),
]);
const receiptSchema = z.object({ inverse_json: z.string() });

export function applyUndoableTaskBatch(
  ctx: WorkspaceMutationContext,
  input: UpdateManyTasksInput,
): TaskBulkUpdateResult {
  const parsed = taskBulkPatchSchema.safeParse(input.patch);
  if (!parsed.success || input.closeDescendantsOf) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid undoable Task update.");
  }
  const inverse: TaskBulkUpdateResult["inverse"] = [];
  const statusMoves: TaskStatusMoveNotice[] = [];
  const update = createBatchUpdater(ctx);
  const tasks = input.ids.map((id) => {
    const before = readStoredTask(ctx.tx, id);
    const after = update({ id, ...parsed.data }, { statusMoves });
    if (!before) return after;
    const patch = {
      ...(before.status_id !== after.statusId && { statusId: before.status_id }),
      ...(before.priority !== after.priority && { priority: before.priority }),
      ...(before.assignee !== storeAssignee(after.assignee) && {
        assignee: parseAssignee(before.assignee),
      }),
    };
    if (Object.keys(patch).length > 0) inverse.push({ id, patch });
    return after;
  });
  recordBatch(ctx, { kind: "update", tasks: inverse });
  return { tasks, inverse, ...(statusMoves.length && { statusMoves }) };
}

function recordBatch(ctx: WorkspaceMutationContext, inverse: z.infer<typeof inverseSchema>): void {
  ctx.tx.run(
    "INSERT INTO task_bulk_operations (id, actor_account_id, inverse_json) VALUES (?, ?, ?)",
    ctx.mutationId,
    ctx.actorAccountId,
    JSON.stringify(inverse),
  );
}

const fieldLabels = { statusId: "status", priority: "priority", assignee: "assignee" } as const;
const fields: readonly TaskBulkField[] = ["statusId", "priority", "assignee"];

function assertStillOwned(
  ctx: WorkspaceMutationContext,
  inverse: z.infer<typeof taskBulkInverseSchema>,
  operationId: string,
): void {
  const task = readStoredTask(ctx.tx, inverse.id);
  if (!task || task.deleted_at !== null) {
    throw new WorkspaceStoreError("CONFLICT", "A Task is unavailable. Nothing was changed.");
  }
  const ref = `${ctx.workspaceKey}-${String(task.number)}`;
  for (const field of fields) {
    if (inverse.patch[field] === undefined) continue;
    const write = readTaskFieldWrite(ctx, task.id, field);
    if (write?.operationId === operationId && write.actorAccountId === ctx.actorAccountId) continue;
    const actor = write && (ctx.getMember(write.actorAccountId)?.name ?? write.actorName);
    const label = fieldLabels[field];
    throw new WorkspaceStoreError(
      "CONFLICT",
      actor
        ? `${actor} changed ${label} on ${ref} after you did. Nothing was changed.`
        : `The ${label} on ${ref} changed after you edited it. Nothing was changed.`,
    );
  }
  const { assignee, statusId } = inverse.patch;
  const member = assignee?.kind === "member" ? ctx.getMember(assignee.accountId) : null;
  if (
    (assignee && (!member || !canBeTaskAssignee(member.role))) ||
    (statusId && !resolveTaskStatusForTaskWrite(ctx, statusId))
  ) {
    throw new WorkspaceStoreError(
      "CONFLICT",
      `The previous assignee or status on ${ref} is unavailable. Nothing was changed.`,
    );
  }
}

const ancestrySchema = z.object({ selected: z.string(), ancestor: z.string() });

export function handleDeleteManyTasks(
  ctx: WorkspaceMutationContext,
  rawPayload: unknown,
): TaskBulkDeleteResult {
  const parsed = taskBulkDeleteInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    const overLimit = parsed.error.issues.some(
      (issue) => issue.code === "too_big" && issue.path[0] === "ids",
    );
    throw new WorkspaceStoreError(
      "INVALID_MUTATION",
      overLimit
        ? `You can delete up to ${String(TASK_UPDATE_MANY_LIMIT)} Tasks at once.`
        : "Invalid batch Task deletion.",
    );
  }
  const { ids } = parsed.data;
  const selected = new Set(ids);
  if (selected.size !== ids.length) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Each Task can appear only once.");
  }
  for (const id of ids) {
    const task = readStoredTask(ctx.tx, id);
    if (!task || task.deleted_at !== null) {
      throw new WorkspaceStoreError(
        "CONFLICT",
        "A selected Task is unavailable. Nothing was deleted.",
      );
    }
  }
  const ancestry = ctx.tx.all(
    `WITH RECURSIVE ancestors(selected, ancestor) AS (
       SELECT id, parent_task_id FROM tasks WHERE id IN (SELECT value FROM json_each(?))
       UNION
       SELECT a.selected, parent.parent_task_id
       FROM ancestors a JOIN tasks parent ON parent.id = a.ancestor
       WHERE parent.deleted_at IS NULL
     )
     SELECT a.selected, a.ancestor FROM ancestors a
     JOIN tasks parent ON parent.id = a.ancestor WHERE parent.deleted_at IS NULL`,
    JSON.stringify(ids),
  );
  const nested = new Set<string>();
  for (const raw of ancestry) {
    const { selected: id, ancestor } = ancestrySchema.parse(raw);
    if (id === ancestor) {
      throw new WorkspaceStoreError(
        "CONFLICT",
        "The selected Tasks have a cycle. Nothing was deleted.",
      );
    }
    if (selected.has(ancestor)) nested.add(id);
  }
  const roots = ids.filter((id) => !nested.has(id));
  const deletedTaskIds = roots.flatMap(
    (id) => handleDeleteTask(ctx, { id, subtree: true }).deletedTaskIds ?? [],
  );
  recordBatch(ctx, { kind: "delete", roots });
  return { deletedTaskIds };
}

function undoBatchDeletion(
  ctx: WorkspaceMutationContext,
  roots: readonly string[],
  operationId: string,
) {
  return roots.map((id) => {
    const root = readStoredTask(ctx.tx, id);
    try {
      return handleRestoreTask(ctx, { id, expectedDeleteMutationId: operationId }).task;
    } catch (error) {
      if (!(error instanceof WorkspaceStoreError)) throw error;
      const ref = root ? `${ctx.workspaceKey}-${String(root.number)}` : "A Task";
      throw new WorkspaceStoreError(
        "CONFLICT",
        `${ref} is no longer in its original deletion batch. Nothing was changed.`,
      );
    }
  });
}

export function handleUndoTaskBulk(
  ctx: WorkspaceMutationContext,
  rawPayload: unknown,
): TaskBatchUpdateResult {
  const parsed = undoTaskBulkInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid bulk Task Undo.");
  }
  const { operationId } = parsed.data;
  const row = ctx.tx.get(
    "SELECT inverse_json FROM task_bulk_operations WHERE id = ? AND actor_account_id = ? AND undone = 0",
    operationId,
    ctx.actorAccountId,
  );
  if (!row) {
    throw new WorkspaceStoreError("CONFLICT", "This Task change is no longer available to undo.");
  }
  const inverse = inverseSchema.parse(JSON.parse(receiptSchema.parse(row).inverse_json));
  let tasks: TaskBatchUpdateResult["tasks"];
  let statusMoves: TaskStatusMoveNotice[] = [];
  if (inverse.kind === "delete") {
    tasks = undoBatchDeletion(ctx, inverse.roots, operationId);
  } else {
    for (const task of inverse.tasks) assertStillOwned(ctx, task, operationId);
    const update = createBatchUpdater(ctx);
    tasks = inverse.tasks.map(({ id, patch }) => update({ id, ...patch }, { statusMoves }));
  }
  ctx.tx.run("UPDATE task_bulk_operations SET undone = 1 WHERE id = ?", operationId);
  return { tasks, ...(statusMoves.length && { statusMoves }) };
}
