import { generateSortKeyBetween } from "@sigo/workspaces/contract";
import { z } from "zod";

import {
  isCanonicalTaskStatus,
  resolveTaskStatus,
  type TaskStatusRow,
} from "../domain/statuses.ts";
import type { TaskOrdering } from "../domain/task-ordering.ts";
import { compareManualTaskOrder, manualTaskOrderPositionSchema } from "./task-manual-order.ts";
import {
  moveTaskResultSchema,
  taskStatusMoveNoticeSchema,
  updateTaskInputSchema,
  type TaskRow,
} from "./tasks.ts";

export const MOVE_TASK_BOARD_MUTATION = "tasks.boardMove";
export const taskBoardPositionSchema: z.ZodObject<
  {
    id: z.ZodString;
    manualOrderKey: z.ZodOptional<z.ZodString>;
    statusId: z.ZodOptional<z.ZodString>;
  },
  z.core.$strict
> = manualTaskOrderPositionSchema.partial({ manualOrderKey: true }).extend({
  statusId: updateTaskInputSchema.shape.statusId,
});
export type TaskBoardPosition = z.infer<typeof taskBoardPositionSchema>;
const boardMovePositionsSchema: z.ZodObject<
  { positions: z.ZodArray<typeof taskBoardPositionSchema> },
  z.core.$strict
> = z.strictObject({ positions: z.array(taskBoardPositionSchema).min(1).max(500) });
const boardMoveUndoSchema: z.ZodObject<{ undoOperationId: z.ZodString }, z.core.$strict> =
  z.strictObject({ undoOperationId: z.string().min(1) });
export const taskBoardMoveInputSchema: z.ZodUnion<
  [typeof boardMovePositionsSchema, typeof boardMoveUndoSchema]
> = z.union([boardMovePositionsSchema, boardMoveUndoSchema]);
export type TaskBoardMoveInput = z.infer<typeof taskBoardMoveInputSchema>;
export const taskBoardMoveResultSchema: z.ZodObject<
  typeof moveTaskResultSchema.shape & {
    statusMoves: z.ZodOptional<z.ZodArray<typeof taskStatusMoveNoticeSchema>>;
  }
> = moveTaskResultSchema.extend({
  statusMoves: z.array(taskStatusMoveNoticeSchema).optional(),
});
export type TaskBoardMoveResult = z.infer<typeof taskBoardMoveResultSchema>;

export type TaskBoardGrouping =
  | "status"
  | "priority"
  | "owner"
  | "project"
  | "label"
  | `label-group:${string}`;
export interface TaskBoardGroup {
  readonly dimension: TaskBoardGrouping;
  readonly value: string | null;
}
export interface TaskBoardCell {
  readonly column: TaskBoardGroup;
  readonly lane?: TaskBoardGroup;
}
export interface TaskBoardDestination extends TaskBoardCell {
  readonly beforeTaskId?: string;
  readonly afterTaskId?: string;
}

export interface TaskBoardMoveRequest {
  readonly tasks: readonly TaskRow[];
  readonly destination: TaskBoardDestination;
  readonly destinationTasks: readonly TaskRow[];
  readonly statuses: readonly TaskStatusRow[];
  readonly ordering: TaskOrdering;
  readonly canMutate: boolean;
}
export type TaskBoardMovePlan =
  | { readonly allowed: false; readonly reason: string }
  | {
      readonly allowed: true;
      readonly positions: readonly TaskBoardPosition[];
      readonly lines: readonly string[];
    };

export const TASK_ORDERING_LABELS: Readonly<Record<TaskOrdering, string>> = {
  manual: "Manual",
  priority: "Priority",
  dueDate: "Due date",
  updated: "Last updated",
  created: "Created",
};

/** Plan a property and position update together from the visible destination. */
export function planTaskBoardMove(request: TaskBoardMoveRequest): TaskBoardMovePlan {
  const { tasks, destination, destinationTasks, statuses, ordering, canMutate } = request;
  if (!canMutate) return { allowed: false, reason: "Guests can't edit" };
  if (!tasks.length || tasks.some((task) => task.deletedAt !== null))
    return { allowed: false, reason: "Task is no longer available" };
  if (destination.column.dimension !== "status" || destination.lane)
    return { allowed: false, reason: "This grouping cannot be moved" };
  const statusById = new Map(statuses.map((status) => [status.id, status]));
  const target =
    destination.column.value === null ? undefined : statusById.get(destination.column.value);
  if (!target || !isCanonicalTaskStatus(target))
    return { allowed: false, reason: "Status is no longer available" };

  const ids = new Set(tasks.map(({ id }) => id));
  const moving = [...new Map(tasks.map((task) => [task.id, task])).values()];
  const changes = moving.map((task): TaskBoardPosition => ({
    id: task.id,
    ...(resolveTaskStatus(task.statusId, statusById)?.id !== target.id && { statusId: target.id }),
  }));
  const changesStatus = changes.some(({ statusId }) => statusId !== undefined);
  const lines = changesStatus ? [`Status \u2192 ${target.name}`] : [];
  if (ordering !== "manual") {
    if (!changesStatus)
      return { allowed: false, reason: `Sorted by ${TASK_ORDERING_LABELS[ordering]}` };
    return {
      allowed: true,
      positions: changes.filter(({ statusId }) => statusId !== undefined),
      lines: [...lines, `Placed by ${TASK_ORDERING_LABELS[ordering]}`],
    };
  }

  const ordered = destinationTasks.toSorted(compareManualTaskOrder);
  const rest = ordered.filter(({ id }) => !ids.has(id));
  let index =
    destination.beforeTaskId === undefined
      ? -1
      : rest.findIndex(({ id }) => id === destination.beforeTaskId);
  if (index < 0) {
    const afterIndex =
      destination.afterTaskId === undefined
        ? -1
        : rest.findIndex(({ id }) => id === destination.afterTaskId);
    index = afterIndex < 0 ? rest.length : afterIndex + 1;
  }
  // Equal concurrent keys form an indivisible interval. Insert immediately after it.
  const previous = rest[index - 1]?.manualOrderKey;
  if (previous !== undefined) {
    while (rest[index]?.manualOrderKey === previous) index += 1;
  }
  const nextOrder = [...rest.slice(0, index), ...moving, ...rest.slice(index)];
  if (
    !changesStatus &&
    nextOrder.length === ordered.length &&
    nextOrder.every(({ id }, i) => id === ordered[i]?.id)
  )
    return { allowed: true, positions: [], lines };
  let before = rest[index - 1]?.manualOrderKey;
  const after = rest[index]?.manualOrderKey;
  const positions = changes.map((change) => {
    const manualOrderKey = generateSortKeyBetween(before, after);
    before = manualOrderKey;
    change.manualOrderKey = manualOrderKey;
    return change;
  });
  return { allowed: true, positions, lines };
}
