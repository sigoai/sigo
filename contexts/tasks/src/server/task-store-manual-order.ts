import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import type { TaskStatusMoveNotice } from "../contract.ts";
import { taskBoardMoveInputSchema, type TaskBoardMoveResult } from "../contract/task-board-move.ts";
import { allocateManualOrderKeys } from "../contract/task-manual-order.ts";
import { applyTaskUpdate } from "./task-store-mutations.ts";
import { emitTask, projectForTask } from "./task-store-records.ts";
import { readStoredTask, toTaskRow } from "./task-store-schema.ts";

const receiptPositionSchema = z.object({
  id: z.string(),
  previousKey: z.string().optional(),
  previousOperationId: z.string().nullable().optional(),
  previousStatusId: z.string().optional(),
  nextStatusId: z.string().optional(),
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
    for (const position of receipt.positions)
      if (position.previousKey !== undefined) keys.add(position.previousKey);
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
      ...(position.previousKey !== undefined && { previousKey: next.get(position.previousKey)! }),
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

export function handleTaskManualOrder(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): TaskBoardMoveResult {
  const parsed = taskBoardMoveInputSchema.safeParse(raw);
  if (!parsed.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Task move.");
  const input = parsed.data;
  const changed: string[] = [];
  const statusMoves: TaskStatusMoveNotice[] = [];
  if ("positions" in input) {
    if (new Set(input.positions.map(({ id }) => id)).size !== input.positions.length) {
      throw new WorkspaceStoreError("INVALID_MUTATION", "Choose each Task only once.");
    }
    const receipt: z.infer<typeof receiptPositionSchema>[] = [];
    for (const position of input.positions) {
      const { id, manualOrderKey, statusId } = position;
      if (manualOrderKey === undefined && statusId === undefined)
        throw new WorkspaceStoreError("INVALID_MUTATION", "Choose a Task property or position.");
      const previous = readLiveTask(ctx, id);
      const status =
        statusId === undefined
          ? undefined
          : applyTaskUpdate(ctx, { id, statusId }, { statusMoves });
      receipt.push({
        id,
        ...(manualOrderKey !== undefined && {
          previousKey: previous.manual_order_key,
          previousOperationId: operationId(ctx, id),
        }),
        ...(status &&
          status.statusId !== previous.status_id && {
            previousStatusId: previous.status_id,
            nextStatusId: status.statusId,
          }),
      });
      if (manualOrderKey !== undefined)
        ctx.tx.run(
          "UPDATE tasks SET manual_order_key = ?, manual_order_operation_id = ? WHERE id = ?",
          manualOrderKey,
          ctx.mutationId,
          id,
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
    for (const { id, previousKey, nextStatusId } of positions) {
      const current = readLiveTask(ctx, id);
      if (
        (previousKey !== undefined && operationId(ctx, id) !== input.undoOperationId) ||
        (nextStatusId !== undefined && current.status_id !== nextStatusId)
      )
        throw new WorkspaceStoreError("CONFLICT", "A Task has moved since this operation.");
    }
    for (const position of positions) {
      if (position.previousStatusId !== undefined)
        applyTaskUpdate(
          ctx,
          { id: position.id, statusId: position.previousStatusId },
          { statusMoves },
        );
      if (position.previousKey !== undefined)
        ctx.tx.run(
          "UPDATE tasks SET manual_order_key = ?, manual_order_operation_id = ? WHERE id = ?",
          position.previousKey,
          position.previousOperationId ?? null,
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
  return { operationId: ctx.mutationId, tasks, ...(statusMoves.length > 0 && { statusMoves }) };
}
