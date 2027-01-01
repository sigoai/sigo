import {
  WorkspaceStoreError,
  readProject,
  type WorkspaceMutationContext,
} from "@sigo/workspaces/server";
import { z } from "zod";

import {
  moveTaskInputSchema,
  type MoveTaskPositionInput,
  type MoveTaskResult,
} from "../contract.ts";
import { assertNoRelationInTree } from "./task-relation-records.ts";
import { askForReview, askForReviewsBelow } from "./task-review.ts";
import { taskInsertionKeys } from "./task-store-position.ts";
import {
  buildDeletedTaskConflictError,
  emitTask,
  emitTaskDescendants,
  projectForTask,
  projectFromParent,
  recordParentChange,
} from "./task-store-records.ts";
import { readStoredTask, toTaskRow, type StoredTaskRow } from "./task-store-schema.ts";

const positionSchema = z.object({
  parentTaskId: z.string().nullable(),
  subTaskOrderKey: z.string().nullable(),
  projectId: z.string().nullable(),
});

const positionChangeSchema = z.object({
  id: z.string(),
  previous: positionSchema,
  next: positionSchema,
});

const receiptSchema = z.object({
  actor_id: z.string(),
  positions_json: z.string(),
  undone: z.number(),
});

type Position = z.infer<typeof positionSchema>;
type PositionChange = z.infer<typeof positionChangeSchema>;

export function handleMoveTask(ctx: WorkspaceMutationContext, rawPayload: unknown): MoveTaskResult {
  const parsed = moveTaskInputSchema.safeParse(rawPayload);
  if (!parsed.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Task move.");
  const input = parsed.data;
  if ("undoOperationId" in input) {
    return undoMove(ctx, input.undoOperationId);
  }
  const positions = planMove(ctx, input);
  const result = applyPositions(ctx, positions);
  ctx.tx.run(
    "INSERT INTO task_move_operations (id, actor_id, positions_json) VALUES (?, ?, ?)",
    ctx.mutationId,
    ctx.actorAccountId,
    JSON.stringify(positions),
  );
  return result;
}

function readLiveTask(ctx: WorkspaceMutationContext, id: string): StoredTaskRow {
  const row = readStoredTask(ctx.tx, id);
  if (!row) throw new WorkspaceStoreError("NOT_FOUND", "Task not found.");
  if (row.deleted_at !== null) throw buildDeletedTaskConflictError(row, ctx.workspaceKey);
  return row;
}

function readPosition(ctx: WorkspaceMutationContext, row: StoredTaskRow): Position {
  return {
    parentTaskId: row.parent_task_id,
    subTaskOrderKey: row.sub_task_order_key,
    projectId: projectForTask(ctx.tx, row),
  };
}

function planMove(ctx: WorkspaceMutationContext, input: MoveTaskPositionInput): PositionChange[] {
  const { ids, parentTaskId, beforeTaskId } = input;
  if (new Set(ids).size !== ids.length) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Choose each Task only once.");
  }
  const previousPositions = ids.map((id) => ({
    id,
    previous: readPosition(ctx, readLiveTask(ctx, id)),
  }));
  const moving = input.keepPositionInParent
    ? previousPositions.filter(({ previous }) => previous.parentTaskId !== parentTaskId)
    : previousPositions;
  const keys = taskInsertionKeys(
    ctx.tx,
    parentTaskId,
    new Set(moving.map(({ id }) => id)),
    beforeTaskId,
  );
  return moving.map(({ id, previous }, index) => ({
    id,
    previous,
    next: {
      parentTaskId,
      subTaskOrderKey: keys[index] ?? null,
      projectId:
        parentTaskId === null
          ? previous.projectId
          : projectFromParent(ctx.tx, id, parentTaskId, undefined),
    },
  }));
}

function undoMove(ctx: WorkspaceMutationContext, operationId: string): MoveTaskResult {
  const raw = ctx.tx.get("SELECT * FROM task_move_operations WHERE id = ?", operationId);
  if (!raw) throw new WorkspaceStoreError("CONFLICT", "The Task move is no longer available.");
  const receipt = receiptSchema.parse(raw);
  if (receipt.actor_id !== ctx.actorAccountId) {
    throw new WorkspaceStoreError("FORBIDDEN", "Only the person who moved the Tasks can undo it.");
  }
  if (receipt.undone) {
    throw new WorkspaceStoreError("CONFLICT", "The Task move was already undone.");
  }
  const positions = z.array(positionChangeSchema).parse(JSON.parse(receipt.positions_json));
  const inverse = positions.map(({ id, previous, next }) => {
    const row = readLiveTask(ctx, id);
    if (
      row.position_operation_id !== operationId ||
      projectForTask(ctx.tx, row) !== next.projectId
    ) {
      throw new WorkspaceStoreError(
        "CONFLICT",
        "A Task changed position or Project after this move.",
      );
    }
    return { id, previous: next, next: previous };
  });
  const result = applyPositions(ctx, inverse);
  ctx.tx.run("UPDATE task_move_operations SET undone = 1 WHERE id = ?", operationId);
  return result;
}

function validatePositions(ctx: WorkspaceMutationContext, changes: readonly PositionChange[]) {
  const planned = new Map(changes.map(({ id, next }) => [id, next]));
  for (const { id, next } of changes) {
    const visited = new Set([id]);
    let current = next;
    while (current.parentTaskId !== null) {
      const parentId = current.parentTaskId;
      if (visited.has(parentId)) {
        throw new WorkspaceStoreError("INVALID_MUTATION", "Task parent would create a cycle.");
      }
      visited.add(parentId);
      const pending = planned.get(parentId);
      if (pending) {
        current = pending;
      } else {
        const parent = readLiveTask(ctx, parentId);
        current = {
          parentTaskId: parent.parent_task_id,
          subTaskOrderKey: parent.sub_task_order_key,
          projectId: parent.project_id,
        };
      }
    }
    if (
      current.projectId !== next.projectId ||
      (next.parentTaskId === null &&
        next.projectId !== null &&
        !readProject(ctx.tx, next.projectId))
    ) {
      throw new WorkspaceStoreError("CONFLICT", "The destination Project has changed.");
    }
  }
}

function applyPositions(
  ctx: WorkspaceMutationContext,
  positions: readonly PositionChange[],
): MoveTaskResult {
  validatePositions(ctx, positions);
  for (const { id, previous, next } of positions) {
    ctx.tx.run(
      `UPDATE tasks SET parent_task_id = ?, sub_task_order_key = ?, project_id = ?,
         position_operation_id = ?, updated_at = ? WHERE id = ?`,
      next.parentTaskId,
      next.subTaskOrderKey,
      next.parentTaskId === null ? next.projectId : null,
      ctx.mutationId,
      ctx.now,
      id,
    );
    recordParentChange(ctx, id, previous.parentTaskId, next.parentTaskId);
  }
  for (const { id } of positions) assertNoRelationInTree(ctx, id);
  const tasks = positions.map(({ id, previous, next }) => {
    const task = toTaskRow(readLiveTask(ctx, id), ctx.workspaceKey, next.projectId);
    emitTask(ctx, task);
    if (previous.projectId !== next.projectId) emitTaskDescendants(ctx, id, next.projectId);
    return task;
  });
  // Another Task above can be reviewed in their place now, or none.
  for (const { id } of positions) {
    askForReview(ctx, readLiveTask(ctx, id));
    askForReviewsBelow(ctx, id);
  }
  return { operationId: ctx.mutationId, tasks };
}
