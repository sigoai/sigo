import { PROJECT_STATUS_LABELS } from "@sigo/workspaces/contract";
import {
  WorkspaceStoreError,
  readActiveProject,
  type WorkspaceMutationContext,
} from "@sigo/workspaces/server";
import { z } from "zod";

import type { TaskStatusMoveNotice } from "../contract.ts";
import {
  taskBoardMoveInputSchema,
  type TaskBoardMoveResult,
  type TaskBoardPosition,
} from "../contract/task-board-move.ts";
import {
  generateManualOrderKey,
  manualTaskOrderInputSchema,
} from "../contract/task-manual-order.ts";
import { resolveTaskLabel } from "../domain/task-labels.ts";
import { readTaskLabels } from "./task-label-records.ts";
import { handleUndoTaskLabels } from "./task-label-undo.ts";
import {
  pruneManualOrderReceipts,
  rebalanceStoredTaskManualOrder,
  receiptPositionSchema,
  receiptSchema,
} from "./task-manual-order-records.ts";
import { readTaskFieldWrite, restoreTaskFieldWrite } from "./task-status-writes.ts";
import { applyTaskUpdate } from "./task-store-mutations.ts";
import { emitTask, placementForTask } from "./task-store-records.ts";
import { readStoredTask, toTaskRow, parseAssignee, storeAssignee } from "./task-store-schema.ts";

const fields = ["statusId", "priority", "assignee", "projectId"] as const;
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

export function emitRebalancedTaskManualOrder(ctx: WorkspaceMutationContext): string[] {
  pruneManualOrderReceipts(ctx.tx, ctx.now);
  const ids = rebalanceStoredTaskManualOrder(ctx.tx);
  for (const id of ids) {
    const row = readStoredTask(ctx.tx, id);
    if (row && row.deleted_at === null)
      emitTask(ctx, toTaskRow(row, ctx.workspaceKey, placementForTask(ctx.tx, row)));
  }
  return ids;
}

/** Reconcile offline coordinates before writing any positions in the batch. */
function reconcilePositions(
  ctx: WorkspaceMutationContext,
  positions: TaskBoardPosition[],
): TaskBoardPosition[] {
  const ids = new Set(positions.map(({ id }) => id));
  const reconciled = new Map<string, string>();
  const previousByInterval = new Map<string, string>();
  const ordered = positions
    .filter(({ manualOrderKey }) => manualOrderKey !== undefined)
    .toSorted((a, b) =>
      a.manualOrderKey! < b.manualOrderKey! ? -1 : Number(a.manualOrderKey !== b.manualOrderKey),
    );
  for (const { id, manualOrderKey, anchors } of ordered) {
    if (!anchors) continue;
    const { before, after } = anchors;
    if (
      (before && (ids.has(before.id) || before.manualOrderKey >= manualOrderKey!)) ||
      (after && (ids.has(after.id) || after.manualOrderKey <= manualOrderKey!))
    ) {
      throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Manual order neighbours.");
    }
    const lower = before && readStoredTask(ctx.tx, before.id);
    const upper = after && readStoredTask(ctx.tx, after.id);
    const lowerKey = lower?.deleted_at === null ? lower.manual_order_key : undefined;
    const upperKey = upper?.deleted_at === null ? upper.manual_order_key : undefined;
    if (lowerKey === before?.manualOrderKey && upperKey === after?.manualOrderKey) continue;
    if ((!lowerKey && !upperKey) || (lowerKey && upperKey && lowerKey >= upperKey)) {
      throw new WorkspaceStoreError(
        "CONFLICT",
        "The destination Tasks have moved or are no longer available.",
      );
    }
    const interval = JSON.stringify([before?.id, after?.id]);
    const key = generateManualOrderKey(previousByInterval.get(interval) ?? lowerKey, upperKey);
    previousByInterval.set(interval, key);
    reconciled.set(id, key);
  }
  return positions.map((position) =>
    reconciled.has(position.id)
      ? { ...position, manualOrderKey: reconciled.get(position.id)! }
      : position,
  );
}

export function handleTaskManualOrder(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): TaskBoardMoveResult {
  const parsed = manualTaskOrderInputSchema.safeParse(raw);
  if (!parsed.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Task move.");
  return handleTaskBoardMove(ctx, parsed.data);
}

function applyBoardMovePositions(
  ctx: WorkspaceMutationContext,
  input: { positions: TaskBoardPosition[] },
  statusMoves: TaskStatusMoveNotice[],
): string[] {
  const changed: string[] = [];
  if (new Set(input.positions.map(({ id }) => id)).size !== input.positions.length) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Choose each Task only once.");
  }
  const receipt: z.infer<typeof receiptPositionSchema>[] = [];
  for (const position of reconcilePositions(ctx, input.positions)) {
    const { id, manualOrderKey, anchors, ...properties } = position;
    if (anchors !== undefined && manualOrderKey === undefined)
      throw new WorkspaceStoreError(
        "INVALID_MUTATION",
        "Manual order neighbours require a position.",
      );
    const hasProperties = Object.values(properties).some((value) => value !== undefined);
    if (manualOrderKey === undefined && !hasProperties)
      throw new WorkspaceStoreError("INVALID_MUTATION", "Choose a Task property or position.");
    const previous = readLiveTask(ctx, id);
    const previousProjectId = placementForTask(ctx.tx, previous).projectId;
    if (properties.projectId != null && properties.projectId !== previousProjectId) {
      const target = readActiveProject(ctx.tx, properties.projectId);
      if (target?.status === "completed" || target?.status === "canceled")
        throw new WorkspaceStoreError(
          "CONFLICT",
          `Project is ${PROJECT_STATUS_LABELS[target.status]}.`,
        );
    }
    if (properties.addLabelIds?.length) {
      const labels = new Map(readTaskLabels(ctx.tx).map((label) => [label.id, label]));
      for (const labelId of properties.addLabelIds) {
        const label = resolveTaskLabel(labelId, labels);
        if (!label || label.archivedAt !== null)
          throw new WorkspaceStoreError("CONFLICT", "This label is no longer available.");
      }
    }
    let changedLabels = false;
    const previousWrites = {
      statusId: readTaskFieldWrite(ctx, id, "statusId"),
      priority: readTaskFieldWrite(ctx, id, "priority"),
      assignee: readTaskFieldWrite(ctx, id, "assignee"),
      projectId: readTaskFieldWrite(ctx, id, "projectId"),
    };
    const updated = hasProperties
      ? applyTaskUpdate(
          ctx,
          {
            id,
            ...properties,
            ...(properties.addLabelIds?.length || properties.removeLabelIds?.length
              ? { labelOperationId: ctx.mutationId }
              : {}),
          },
          {
            statusMoves,
            onLabelChanges: () => {
              changedLabels = true;
            },
          },
        )
      : undefined;
    receipt.push({
      id,
      previousWrites,
      ...(manualOrderKey !== undefined && {
        previousKey: previous.manual_order_key,
        previousOperationId: operationId(ctx, id),
      }),
      ...(updated &&
        updated.statusId !== previous.status_id && {
          previousStatusId: previous.status_id,
          nextStatusId: updated.statusId,
        }),
      ...(updated &&
        updated.priority !== previous.priority && {
          previousPriority: previous.priority,
          nextPriority: updated.priority,
        }),
      ...(updated &&
        storeAssignee(updated.assignee) !== previous.assignee && {
          previousAssignee: parseAssignee(previous.assignee),
          nextAssignee: updated.assignee,
        }),
      ...(updated &&
        updated.projectId !== previousProjectId && {
          previousProjectId,
          previousOutcomeId: previous.outcome_id,
          nextProjectId: updated.projectId,
        }),
      changedLabels,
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
    "INSERT INTO task_manual_order_operations (id, actor_id, positions_json, created_at) VALUES (?, ?, ?, ?)",
    ctx.mutationId,
    ctx.actorAccountId,
    JSON.stringify(receipt),
    ctx.now,
  );
  return changed;
}

function applyBoardMoveUndo(
  ctx: WorkspaceMutationContext,
  input: { undoOperationId: string },
  statusMoves: TaskStatusMoveNotice[],
): string[] {
  const changed: string[] = [];
  const rawReceipt = ctx.tx.get(
    "SELECT * FROM task_manual_order_operations WHERE id = ?",
    input.undoOperationId,
  );
  if (!rawReceipt) throw new WorkspaceStoreError("CONFLICT", "This move is no longer available.");
  const receipt = receiptSchema.parse(rawReceipt);
  if (receipt.actor_id !== ctx.actorAccountId)
    throw new WorkspaceStoreError("FORBIDDEN", "Only the person who moved the Tasks can undo it.");
  if (receipt.undone) throw new WorkspaceStoreError("CONFLICT", "This move was already undone.");
  const positions = z.array(receiptPositionSchema).parse(JSON.parse(receipt.positions_json));
  for (const {
    id,
    previousKey,
    nextStatusId,
    nextPriority,
    nextAssignee,
    nextProjectId,
  } of positions) {
    const current = readLiveTask(ctx, id);
    const expected = {
      statusId: nextStatusId,
      priority: nextPriority,
      assignee: nextAssignee,
      projectId: nextProjectId,
    };
    if (
      (previousKey !== undefined && operationId(ctx, id) !== input.undoOperationId) ||
      fields.some(
        (field) =>
          expected[field] !== undefined &&
          readTaskFieldWrite(ctx, id, field)?.operationId !== input.undoOperationId,
      ) ||
      (nextStatusId !== undefined && current.status_id !== nextStatusId) ||
      (nextPriority !== undefined && current.priority !== nextPriority) ||
      (nextAssignee !== undefined && current.assignee !== storeAssignee(nextAssignee)) ||
      (nextProjectId !== undefined && placementForTask(ctx.tx, current).projectId !== nextProjectId)
    )
      throw new WorkspaceStoreError("CONFLICT", "A Task has moved since this operation.");
  }
  if (positions.some(({ changedLabels }) => changedLabels))
    handleUndoTaskLabels(ctx, { operationId: input.undoOperationId });
  for (const position of positions) {
    const {
      previousStatusId: statusId,
      previousPriority: priority,
      previousAssignee: assignee,
      previousProjectId: projectId,
      previousOutcomeId: outcomeId,
    } = position;
    if (
      statusId !== undefined ||
      priority !== undefined ||
      assignee !== undefined ||
      projectId !== undefined
    )
      applyTaskUpdate(
        ctx,
        { id: position.id, statusId, priority, assignee, projectId, outcomeId },
        { statusMoves },
      );
    const previous = { statusId, priority, assignee, projectId };
    for (const field of fields) {
      if (previous[field] !== undefined)
        restoreTaskFieldWrite(ctx, position.id, field, position.previousWrites?.[field] ?? null);
    }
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
  return changed;
}

export function handleTaskBoardMove(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): TaskBoardMoveResult {
  const parsed = taskBoardMoveInputSchema.safeParse(raw);
  if (!parsed.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Task move.");
  const input = parsed.data;
  pruneManualOrderReceipts(ctx.tx, ctx.now);
  const statusMoves: TaskStatusMoveNotice[] = [];
  const changed =
    "positions" in input
      ? applyBoardMovePositions(ctx, input, statusMoves)
      : applyBoardMoveUndo(ctx, input, statusMoves);
  const ids = new Set([...changed, ...rebalanceStoredTaskManualOrder(ctx.tx)]);
  const previousPositions =
    "positions" in input
      ? z
          .array(receiptPositionSchema)
          .parse(
            JSON.parse(
              receiptSchema.parse(
                ctx.tx.get(
                  "SELECT * FROM task_manual_order_operations WHERE id = ?",
                  ctx.mutationId,
                ),
              ).positions_json,
            ),
          )
          .flatMap(({ id, previousKey }) =>
            previousKey === undefined ? [] : [{ id, manualOrderKey: previousKey }],
          )
      : undefined;
  const tasks = [];
  for (const id of ids) {
    const row = readStoredTask(ctx.tx, id);
    if (!row || row.deleted_at !== null) continue;
    const task = toTaskRow(row, ctx.workspaceKey, placementForTask(ctx.tx, row));
    emitTask(ctx, task);
    if (changed.includes(id)) tasks.push(task);
  }
  return {
    operationId: ctx.mutationId,
    tasks,
    ...(statusMoves.length > 0 && { statusMoves }),
    ...(previousPositions && { previousPositions }),
  };
}
