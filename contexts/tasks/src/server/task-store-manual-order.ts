import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import type { MoveTaskResult } from "../contract.ts";
import {
  allocateManualOrderKeys,
  manualTaskOrderInputSchema,
} from "../contract/task-manual-order.ts";
import { emitTask, projectForTask } from "./task-store-records.ts";
import { readStoredTask, toTaskRow } from "./task-store-schema.ts";

const receiptPositionSchema = z.object({
  id: z.string(),
  previousKey: z.string(),
  previousOperationId: z.string().nullable(),
});
const receiptSchema = z.object({
  actor_id: z.string(),
  positions_json: z.string(),
  undone: z.number(),
});
const keyRowSchema = z.object({ id: z.string(), manual_order_key: z.string() });
const operationIdSchema = z.object({ manual_order_operation_id: z.string().nullable() });

function readLiveTask(ctx: WorkspaceMutationContext, id: string) {
  const task = readStoredTask(ctx.tx, id);
  if (!task || task.deleted_at !== null)
    throw new WorkspaceStoreError("CONFLICT", "A Task is no longer available.");
  return task;
}

function operationId(ctx: WorkspaceMutationContext, id: string) {
  return operationIdSchema.parse(
    ctx.tx.get("SELECT manual_order_operation_id FROM tasks WHERE id = ?", id),
  ).manual_order_operation_id;
}

/** All changed keys, including retained Undo keys, are rescaled in the same transaction. */
function rebalanceTaskManualOrder(ctx: WorkspaceMutationContext): string[] {
  if (!ctx.tx.get("SELECT id FROM tasks WHERE length(manual_order_key) > 64 LIMIT 1")) return [];
  const tasks = z.array(keyRowSchema).parse(ctx.tx.all("SELECT id, manual_order_key FROM tasks"));
  const receipts = z
    .array(z.object({ id: z.string(), positions_json: z.string() }))
    .parse(
      ctx.tx.all("SELECT id, positions_json FROM task_manual_order_operations WHERE undone = 0"),
    )
    .map((row) => ({
      id: row.id,
      positions: z.array(receiptPositionSchema).parse(JSON.parse(row.positions_json)),
    }));
  const keys = new Set(tasks.map((task) => task.manual_order_key));
  for (const receipt of receipts)
    for (const position of receipt.positions) keys.add(position.previousKey);
  const orderedKeys = [...keys].sort();
  const replacements = allocateManualOrderKeys(orderedKeys.length);
  const next = new Map(orderedKeys.map((key, index) => [key, replacements[index]!]));
  for (const task of tasks)
    ctx.tx.run(
      "UPDATE tasks SET manual_order_key = ? WHERE id = ?",
      next.get(task.manual_order_key)!,
      task.id,
    );
  for (const receipt of receipts) {
    const positions = receipt.positions.map((position) => ({
      ...position,
      previousKey: next.get(position.previousKey)!,
    }));
    ctx.tx.run(
      "UPDATE task_manual_order_operations SET positions_json = ? WHERE id = ?",
      JSON.stringify(positions),
      receipt.id,
    );
  }
  return tasks.map(({ id }) => id);
}

export function emitRebalancedTaskManualOrder(ctx: WorkspaceMutationContext): string[] {
  const ids = rebalanceTaskManualOrder(ctx);
  for (const id of ids) {
    const row = readStoredTask(ctx.tx, id);
    if (row && row.deleted_at === null)
      emitTask(ctx, toTaskRow(row, ctx.workspaceKey, projectForTask(ctx.tx, row)));
  }
  return ids;
}

export function handleTaskManualOrder(ctx: WorkspaceMutationContext, raw: unknown): MoveTaskResult {
  const parsed = manualTaskOrderInputSchema.safeParse(raw);
  if (!parsed.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Manual order.");
  const input = parsed.data;
  const changed: string[] = [];
  if ("positions" in input) {
    if (new Set(input.positions.map(({ id }) => id)).size !== input.positions.length) {
      throw new WorkspaceStoreError("INVALID_MUTATION", "Choose each Task only once.");
    }
    const receipt = input.positions.map(({ id }) => ({
      id,
      previousKey: readLiveTask(ctx, id).manual_order_key,
      previousOperationId: operationId(ctx, id),
    }));
    for (const position of input.positions) {
      ctx.tx.run(
        "UPDATE tasks SET manual_order_key = ?, manual_order_operation_id = ? WHERE id = ?",
        position.manualOrderKey,
        ctx.mutationId,
        position.id,
      );
      changed.push(position.id);
    }
    ctx.tx.run(
      "INSERT INTO task_manual_order_operations (id, actor_id, positions_json) VALUES (?, ?, ?)",
      ctx.mutationId,
      ctx.actorAccountId,
      JSON.stringify(receipt),
    );
  } else {
    const rawReceipt = ctx.tx.get(
      "SELECT * FROM task_manual_order_operations WHERE id = ?",
      input.undoOperationId,
    );
    if (!rawReceipt) throw new WorkspaceStoreError("CONFLICT", "This move is no longer available.");
    const receipt = receiptSchema.parse(rawReceipt);
    if (receipt.actor_id !== ctx.actorAccountId)
      throw new WorkspaceStoreError(
        "FORBIDDEN",
        "Only the person who moved the Tasks can undo it.",
      );
    if (receipt.undone) throw new WorkspaceStoreError("CONFLICT", "This move was already undone.");
    const positions = z.array(receiptPositionSchema).parse(JSON.parse(receipt.positions_json));
    for (const { id } of positions) {
      readLiveTask(ctx, id);
      if (operationId(ctx, id) !== input.undoOperationId)
        throw new WorkspaceStoreError("CONFLICT", "A Task has moved since this operation.");
    }
    for (const position of positions) {
      ctx.tx.run(
        "UPDATE tasks SET manual_order_key = ?, manual_order_operation_id = ? WHERE id = ?",
        position.previousKey,
        position.previousOperationId,
        position.id,
      );
      changed.push(position.id);
    }
    ctx.tx.run(
      "UPDATE task_manual_order_operations SET undone = 1 WHERE id = ?",
      input.undoOperationId,
    );
  }
  const ids = new Set([...changed, ...rebalanceTaskManualOrder(ctx)]);
  const tasks = [];
  for (const id of ids) {
    const row = readStoredTask(ctx.tx, id);
    if (!row || row.deleted_at !== null) continue;
    const task = toTaskRow(row, ctx.workspaceKey, projectForTask(ctx.tx, row));
    emitTask(ctx, task);
    if (changed.includes(id)) tasks.push(task);
  }
  return { operationId: ctx.mutationId, tasks };
}
