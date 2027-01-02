import type { SqliteExecutor } from "@sigo/sqlite-store";
import { WORKSPACE_MUTATION_RETENTION_MS } from "@sigo/workspaces/contract";
import { z } from "zod";

import { allocateManualOrderKeys } from "../contract/task-manual-order.ts";
import { taskAssigneeSchema, type TaskAssignee } from "../domain/assignee.ts";
import { taskPrioritySchema, type TaskPriority } from "../domain/priority.ts";
import { fieldWriteSchema, type TaskFieldWrite, type TaskField } from "./task-status-writes.ts";

interface ReceiptPosition {
  id: string;
  previousKey?: string | undefined;
  previousOperationId?: string | null | undefined;
  previousStatusId?: string | undefined;
  nextStatusId?: string | undefined;
  previousPriority?: TaskPriority | undefined;
  nextPriority?: TaskPriority | undefined;
  previousAssignee?: TaskAssignee | undefined;
  nextAssignee?: TaskAssignee | undefined;
  previousProjectId?: string | null | undefined;
  previousOutcomeId?: string | null | undefined;
  nextProjectId?: string | null | undefined;
  changedLabels?: boolean | undefined;
  previousWrites?: Record<TaskField, TaskFieldWrite | null> | undefined;
}

export const receiptPositionSchema: z.ZodType<ReceiptPosition> = z.object({
  id: z.string(),
  previousKey: z.string().optional(),
  previousOperationId: z.string().nullable().optional(),
  previousStatusId: z.string().optional(),
  nextStatusId: z.string().optional(),
  previousPriority: taskPrioritySchema.optional(),
  nextPriority: taskPrioritySchema.optional(),
  previousAssignee: taskAssigneeSchema.optional(),
  nextAssignee: taskAssigneeSchema.optional(),
  previousProjectId: z.string().nullable().optional(),
  previousOutcomeId: z.string().nullable().optional(),
  nextProjectId: z.string().nullable().optional(),
  changedLabels: z.boolean().optional(),
  previousWrites: z
    .object({
      statusId: fieldWriteSchema.nullable(),
      priority: fieldWriteSchema.nullable(),
      assignee: fieldWriteSchema.nullable(),
      projectId: fieldWriteSchema.nullable(),
    })
    .optional(),
});
export const receiptSchema: z.ZodObject<{
  actor_id: z.ZodString;
  positions_json: z.ZodString;
  undone: z.ZodNumber;
}> = z.object({
  actor_id: z.string(),
  positions_json: z.string(),
  undone: z.number(),
});
const keyRowSchema = z.object({ id: z.string(), manual_order_key: z.string() });
/** All changed keys, including retained Undo keys, are rescaled in the same transaction. */
export function rebalanceStoredTaskManualOrder(tx: SqliteExecutor, normalize = false): string[] {
  if (!normalize && !tx.get("SELECT id FROM tasks WHERE length(manual_order_key) > 64 LIMIT 1"))
    return [];
  const tasks = z.array(keyRowSchema).parse(tx.all("SELECT id, manual_order_key FROM tasks"));
  const receipts = z
    .array(z.object({ id: z.string(), positions_json: z.string() }))
    .parse(tx.all("SELECT id, positions_json FROM task_manual_order_operations WHERE undone = 0"))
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
    tx.run(
      "UPDATE tasks SET manual_order_key = ? WHERE id = ?",
      next.get(task.manual_order_key)!,
      task.id,
    );
  for (const receipt of receipts) {
    const positions = receipt.positions.map((position) => ({
      ...position,
      ...(position.previousKey !== undefined && { previousKey: next.get(position.previousKey)! }),
    }));
    tx.run(
      "UPDATE task_manual_order_operations SET positions_json = ? WHERE id = ?",
      JSON.stringify(positions),
      receipt.id,
    );
  }
  return tasks.map(({ id }) => id);
}

export function pruneManualOrderReceipts(tx: SqliteExecutor, now: number): void {
  tx.run(
    "DELETE FROM task_manual_order_operations WHERE created_at < ? OR undone = 1",
    now - WORKSPACE_MUTATION_RETENTION_MS,
  );
}
