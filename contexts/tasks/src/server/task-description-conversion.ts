import {
  descriptionConversionSourceSchema,
  descriptionConversionSpanSchema,
  type DescriptionConversionSpan,
  type DescriptionConversionBatch,
  type DescriptionConversionEntry,
  type DescriptionConversionSource,
} from "@sigo/collab/schema";
import type { SqliteExecutor } from "@sigo/sqlite-store";
import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import { createManyTasksResultSchema, type CreateTaskInput } from "../contract.ts";

function entryKey(entry: DescriptionConversionEntry): string {
  if (entry.itemId) return JSON.stringify(["item", entry.itemId]);
  return JSON.stringify([
    "range",
    entry.blockId,
    entry.startAnchor ?? entry.from,
    entry.endAnchor ?? entry.to,
  ]);
}

const claimSchema = z.object({
  batch_id: z.string(),
  spans_json: z.string().nullable(),
  whole_item: z.number(),
});

const batchSchema = z.object({
  actor_id: z.string(),
  result_json: z.string(),
  source_json: z.string(),
  undone_mutation_id: z.string().nullable(),
  tasks_live: z.number(),
});
const spansSchema = z.array(descriptionConversionSpanSchema);

function overlaps(
  left: readonly DescriptionConversionSpan[],
  right: readonly DescriptionConversionSpan[],
): boolean {
  return left.some((a) =>
    right.some((b) => a.client === b.client && a.start < b.end && b.start < a.end),
  );
}

export function readTaskDescriptionConversion(
  tx: SqliteExecutor,
  taskId: string,
  operationId: string,
): DescriptionConversionBatch | null {
  const row = tx.get(
    `SELECT b.actor_id, b.result_json, b.undone_mutation_id, c.source_json,
       NOT EXISTS (
         SELECT 1 FROM task_create_batch_items i LEFT JOIN tasks t ON t.id = i.task_id
         WHERE i.batch_id = b.id AND (t.id IS NULL OR t.deleted_at IS NOT NULL)
       ) AS tasks_live
       FROM task_description_conversions c JOIN task_create_batches b ON b.id = c.batch_id
       WHERE c.source_task_id = ? AND c.batch_id = ? AND b.purged = 0`,
    taskId,
    operationId,
  );
  if (!row) return null;
  const batch = batchSchema.parse(row);
  const result = createManyTasksResultSchema.parse(JSON.parse(batch.result_json));
  return {
    source: descriptionConversionSourceSchema.parse(JSON.parse(batch.source_json)),
    actorId: batch.actor_id,
    tasks: result.tasks.map(({ task }) => ({ id: task.id, title: task.title })),
    undone: batch.undone_mutation_id !== null,
    tasksLive: batch.tasks_live === 1,
  };
}

/** Reserves conversion sources as part of the same transaction as the creation batch. */
export function claimTaskDescriptionConversion(
  ctx: WorkspaceMutationContext,
  source: DescriptionConversionSource,
  tasks: readonly CreateTaskInput[],
): string | null {
  if (source.entries.length !== tasks.length) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Provide one Task per selected item.");
  }
  const parents = new Set([source.taskId]);
  for (const task of tasks) {
    if (!task.parentTaskId || !parents.has(task.parentTaskId) || task.id === source.taskId) {
      throw new WorkspaceStoreError("INVALID_MUTATION", "Create sub-tasks of the source Task.");
    }
    parents.add(task.id);
  }

  const keys = source.entries.map(entryKey);
  if (new Set(keys).size !== keys.length) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Select each description item once.");
  }
  const owners = new Map<string, string>();
  for (const entry of source.entries) {
    const key = entryKey(entry);
    const exact = ctx.tx.get(
      "SELECT batch_id FROM task_conversion_claims WHERE source_task_id = ? AND source_key = ?",
      source.taskId,
      key,
    );
    if (typeof exact?.["batch_id"] === "string") {
      owners.set(key, exact["batch_id"]);
      continue;
    }
    const nearby = ctx.tx
      .all(
        `SELECT batch_id, spans_json, whole_item
       FROM task_conversion_claims WHERE source_task_id = ? AND block_id = ?`,
        source.taskId,
        entry.blockId,
      )
      .map((row) => claimSchema.parse(row));
    const spans = entry.spans ? JSON.stringify(entry.spans) : null;
    const duplicate = spans && nearby.find((claim) => claim.spans_json === spans);
    if (duplicate) {
      owners.set(key, duplicate.batch_id);
      continue;
    }
    if (
      nearby.some(
        (claim) =>
          entry.itemId ||
          claim.whole_item ||
          (entry.spans &&
            claim.spans_json &&
            overlaps(entry.spans, spansSchema.parse(JSON.parse(claim.spans_json)))),
      )
    ) {
      throw new WorkspaceStoreError("CONFLICT", "Another conversion overlaps this selection.");
    }
  }
  if (owners.size === 0) return null;
  const owner = owners.get(keys[0] ?? "");
  if (owner && owners.size === keys.length && [...owners.values()].every((id) => id === owner)) {
    const winner = ctx.tx.get(
      "SELECT COUNT(*) AS count FROM task_conversion_claims WHERE batch_id = ?",
      owner,
    );
    if (winner?.["count"] === keys.length) return owner;
  }
  throw new WorkspaceStoreError("CONFLICT", "Another conversion overlaps this selection.");
}

export function recordTaskDescriptionConversion(
  ctx: WorkspaceMutationContext,
  source: DescriptionConversionSource,
): void {
  ctx.tx.run(
    "INSERT INTO task_description_conversions (batch_id, source_task_id, source_json) VALUES (?, ?, ?)",
    ctx.mutationId,
    source.taskId,
    JSON.stringify(source),
  );
  for (const entry of source.entries) {
    ctx.tx.run(
      `INSERT INTO task_conversion_claims
       (source_task_id, source_key, block_id, range_from, range_to, whole_item, batch_id, spans_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      source.taskId,
      entryKey(entry),
      entry.blockId,
      entry.from,
      entry.to,
      entry.itemId ? 1 : 0,
      ctx.mutationId,
      entry.spans ? JSON.stringify(entry.spans) : null,
    );
  }
}
