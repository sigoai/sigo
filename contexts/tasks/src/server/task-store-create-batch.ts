import type { DescriptionConversionSource } from "@sigo/collab/schema";
import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  createManyTasksInputSchema,
  createManyTasksResultSchema,
  type CreateManyTasksResult,
  type CreateTaskInput,
  type TaskAddedSubTask,
  type UndoCreatedTasksResult,
} from "../contract.ts";
import {
  claimTaskDescriptionConversion,
  recordTaskDescriptionConversion,
} from "./task-description-conversion.ts";
import { createTask } from "./task-store-create.ts";
import { handleDeleteTask } from "./task-store-deletion.ts";
import { recordTaskEvent } from "./task-store-records.ts";
import { readStoredTask } from "./task-store-schema.ts";

const batchReceiptSchema = z.object({
  actor_id: z.string(),
  result_json: z.string(),
  undone_mutation_id: z.string().nullable(),
  purged: z.number(),
});

const conflictSchema = z.enum(["edited", "moved", "deleted", "child", "comment"]);
const conflictMessages = {
  edited: (task: string) => `Someone edited ${task}`,
  moved: (task: string) => `Someone moved ${task}`,
  deleted: (task: string) => `Someone deleted ${task}`,
  child: (task: string) => `Someone added a sub-task to ${task}`,
  comment: (task: string) => `Someone added a comment to ${task}`,
};

function readBatchReceipt(ctx: WorkspaceMutationContext, operationId: string) {
  const raw = ctx.tx.get("SELECT * FROM task_create_batches WHERE id = ?", operationId);
  if (!raw) return null;
  const receipt = batchReceiptSchema.parse(raw);
  if (receipt.actor_id !== ctx.actorAccountId) {
    throw new WorkspaceStoreError(
      "FORBIDDEN",
      "Only the person who created these Tasks can undo the batch.",
    );
  }
  return receipt;
}

export function handleCreateManyTasks(
  ctx: WorkspaceMutationContext,
  rawPayload: unknown,
): CreateManyTasksResult | UndoCreatedTasksResult {
  const parsed = createManyTasksInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Provide between 1 and 50 Tasks.");
  }
  const input = parsed.data;
  return "tasks" in input
    ? createBatch(ctx, input.tasks, input.conversion)
    : undoBatch(ctx, input.undoOperationId);
}

function createBatch(
  ctx: WorkspaceMutationContext,
  inputs: readonly CreateTaskInput[],
  conversion?: DescriptionConversionSource,
): CreateManyTasksResult {
  const receipt = readBatchReceipt(ctx, ctx.mutationId);
  if (receipt) return createManyTasksResultSchema.parse(JSON.parse(receipt.result_json));

  if (conversion) {
    const winner = claimTaskDescriptionConversion(ctx, conversion, inputs);
    if (winner) {
      const existing = batchReceiptSchema.parse(
        ctx.tx.get("SELECT * FROM task_create_batches WHERE id = ?", winner),
      );
      return createManyTasksResultSchema.parse(JSON.parse(existing.result_json));
    }
  }
  const ids = new Set(inputs.map(({ id }) => id));
  if (ids.size !== inputs.length) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Provide each Task id only once.");
  }

  const createdIds = new Set<string>();
  const tasks = inputs.map((input) => {
    const parentId = input.parentTaskId;
    if (parentId && ids.has(parentId) && !createdIds.has(parentId)) {
      throw new WorkspaceStoreError(
        "INVALID_MUTATION",
        "List each parent Task before its children.",
      );
    }
    const result = createTask(ctx, input);
    createdIds.add(input.id);
    return result;
  });
  for (const { task } of tasks) {
    task.manualOrderKey = readStoredTask(ctx.tx, task.id)?.manual_order_key ?? task.manualOrderKey;
  }
  const result = { operationId: ctx.mutationId, tasks };
  ctx.tx.run(
    "INSERT INTO task_create_batches (id, actor_id, result_json) VALUES (?, ?, ?)",
    ctx.mutationId,
    ctx.actorAccountId,
    JSON.stringify(result),
  );
  for (const id of ids) {
    ctx.tx.run(
      "INSERT INTO task_create_batch_items (task_id, batch_id) VALUES (?, ?)",
      id,
      ctx.mutationId,
    );
  }
  if (conversion) recordTaskDescriptionConversion(ctx, conversion);
  recordBatchActivity(ctx, result);
  return result;
}

function recordBatchActivity(ctx: WorkspaceMutationContext, result: CreateManyTasksResult) {
  const externalParentByTask = new Map<string, { id: string; depth: number }>();
  const itemsByParent = new Map<string, TaskAddedSubTask[]>();
  for (const { task } of result.tasks) {
    if (task.parentTaskId === null || task.identifier === null) continue;
    const inherited = externalParentByTask.get(task.parentTaskId);
    const parent = inherited
      ? { id: inherited.id, depth: inherited.depth + 1 }
      : { id: task.parentTaskId, depth: 0 };
    externalParentByTask.set(task.id, parent);
    const items = itemsByParent.get(parent.id) ?? [];
    items.push({
      id: task.id,
      title: task.title,
      identifier: task.identifier,
      depth: parent.depth,
    });
    itemsByParent.set(parent.id, items);
  }

  for (const [taskId, subTasks] of itemsByParent) {
    recordTaskEvent(ctx, {
      taskId,
      kind: "sub_tasks_added",
      actorAccountId: ctx.actorAccountId,
      actorName: ctx.actorName,
      fromValue: null,
      toValue: result.operationId,
      payload: { subTasks },
      note: null,
      createdAt: ctx.now,
    });
  }
}

function undoBatch(ctx: WorkspaceMutationContext, operationId: string): UndoCreatedTasksResult {
  const receipt = readBatchReceipt(ctx, operationId);
  if (!receipt)
    throw new WorkspaceStoreError("CONFLICT", "This creation batch is no longer available.");
  const conversion = ctx.tx.get(
    "SELECT 1 FROM task_description_conversions WHERE batch_id = ?",
    operationId,
  );
  if (conversion && !ctx.internal) {
    throw new WorkspaceStoreError("FORBIDDEN", "Undo this conversion from the description.");
  }
  if (receipt.purged) {
    throw new WorkspaceStoreError(
      "CONFLICT",
      "Tasks in this creation batch were permanently deleted.",
    );
  }
  const { tasks } = createManyTasksResultSchema.parse(JSON.parse(receipt.result_json));
  const deletedTaskIds = tasks.map(({ task }) => task.id);
  const result: UndoCreatedTasksResult = { operationId, tasks: [], deletedTaskIds };
  if (receipt.undone_mutation_id === ctx.mutationId) return result;
  if (receipt.undone_mutation_id !== null) {
    throw new WorkspaceStoreError("CONFLICT", "These Tasks were already undone.");
  }

  const ids = new Set(deletedTaskIds);
  for (const { task } of tasks) {
    const stored = readStoredTask(ctx.tx, task.id);
    const item = ctx.tx.get(
      "SELECT conflict FROM task_create_batch_items WHERE task_id = ? AND batch_id = ?",
      task.id,
      operationId,
    );
    const conflict =
      !stored || stored.deleted_at !== null
        ? "deleted"
        : conflictSchema.safeParse(item?.["conflict"]).data;
    if (conflict || !item) {
      const message = conflictMessages[conflict ?? "edited"](task.identifier ?? task.title);
      throw new WorkspaceStoreError(
        "CONFLICT",
        `Could not undo. ${message}. Nothing was changed.`,
        {
          reason: "task_create_batch_undo_conflict",
          taskId: task.id,
        },
      );
    }
  }

  // The guards above prove that each subtree contains only its original batch members.
  for (const { task } of tasks) {
    if (task.parentTaskId === null || !ids.has(task.parentTaskId)) {
      handleDeleteTask(ctx, { id: task.id, subtree: true }, ids);
    }
  }
  ctx.tx.run(
    "UPDATE task_create_batches SET undone_mutation_id = ? WHERE id = ?",
    ctx.mutationId,
    operationId,
  );
  if (conversion) {
    ctx.tx.run("DELETE FROM task_conversion_claims WHERE batch_id = ?", operationId);
  }
  return result;
}
