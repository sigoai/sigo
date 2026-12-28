import {
  PROJECT_STATUS_LABELS,
  type WorkspaceProject,
  type WorkspaceRole,
} from "@sigo/workspaces/contract";
import { z } from "zod";

import { memberAssignee, sameAssignee } from "../domain/assignee.ts";
import { canBeTaskAssignee } from "../domain/permissions.ts";
import { TASK_PRIORITY_LABELS, taskPrioritySchema } from "../domain/priority.ts";
import {
  isCanonicalTaskStatus,
  resolveTaskStatus,
  type TaskStatusRow,
} from "../domain/statuses.ts";
import { planTaskLabelDiff } from "../domain/task-label-diff.ts";
import { resolveTaskLabels } from "../domain/task-labels.ts";
import type { TaskOrdering } from "../domain/task-ordering.ts";
import type { TaskLabelGroupRow } from "./task-label-groups.ts";
import { TASK_LABEL_LIMIT, TASK_LABEL_LIMIT_MESSAGE, type TaskLabelRow } from "./task-labels.ts";
import {
  compareManualTaskOrder,
  generateManualOrderKey,
  manualTaskOrderPositionSchema,
  manualOrderAnchorsSchema,
} from "./task-manual-order.ts";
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
    anchors: z.ZodOptional<typeof manualOrderAnchorsSchema>;
  } & Pick<
    typeof updateTaskInputSchema.shape,
    "statusId" | "priority" | "assignee" | "projectId" | "addLabelIds" | "removeLabelIds"
  >,
  z.core.$strict
> = manualTaskOrderPositionSchema.partial({ manualOrderKey: true }).extend({
  statusId: updateTaskInputSchema.shape.statusId,
  priority: updateTaskInputSchema.shape.priority,
  assignee: updateTaskInputSchema.shape.assignee,
  projectId: updateTaskInputSchema.shape.projectId,
  addLabelIds: updateTaskInputSchema.shape.addLabelIds,
  removeLabelIds: updateTaskInputSchema.shape.removeLabelIds,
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
    previousPositions: z.ZodOptional<z.ZodArray<typeof taskBoardPositionSchema>>;
  }
> = moveTaskResultSchema.extend({
  statusMoves: z.array(taskStatusMoveNoticeSchema).optional(),
  previousPositions: z.array(taskBoardPositionSchema).optional(),
});
export type TaskBoardMoveResult = z.infer<typeof taskBoardMoveResultSchema>;

export type TaskBoardGrouping =
  | "status"
  | "priority"
  | "assignee"
  | "project"
  | "label"
  | `label-group:${string}`;
export type TaskBoardDimension = Exclude<TaskBoardGrouping, `label-group:${string}`>;

export function taskBoardDimension(grouping: TaskBoardGrouping): TaskBoardDimension {
  switch (grouping) {
    case "status":
    case "priority":
    case "assignee":
    case "project":
    case "label":
      return grouping;
    default:
      return "label";
  }
}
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
  readonly sourceGroups?: ReadonlyMap<string, TaskBoardCell>;
  readonly members?: readonly TaskBoardMember[];
  readonly projects?: ReadonlyMap<string, Pick<WorkspaceProject, "name" | "status" | "deletedAt">>;
  readonly labels?: ReadonlyMap<string, TaskLabelRow>;
  readonly labelGroups?: ReadonlyMap<string, TaskLabelGroupRow>;
  readonly ordering: TaskOrdering;
  readonly canMutate: boolean;
}
export interface TaskBoardMember {
  readonly accountId: string;
  readonly name: string;
  readonly role: WorkspaceRole;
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
  const { tasks, destination, destinationTasks, ordering, canMutate } = request;
  if (!canMutate) return { allowed: false, reason: "Guests can't edit" };
  if (
    destination.lane &&
    taskBoardDimension(destination.column.dimension) ===
      taskBoardDimension(destination.lane.dimension)
  )
    return { allowed: false, reason: "Columns and Swimlanes must use different properties" };
  if (!tasks.length || tasks.some((task) => task.deletedAt !== null))
    return { allowed: false, reason: "Task is no longer available" };
  const ids = new Set(tasks.map(({ id }) => id));
  if (ids.size > 500) return { allowed: false, reason: "Select up to 500 Tasks" };
  const moving = [...new Map(tasks.map((task) => [task.id, task])).values()];
  const changes = moving.map((task): TaskBoardPosition => ({ id: task.id }));
  const lines: string[] = [];
  for (const group of [destination.column, destination.lane]) {
    if (!group) continue;
    const previews = new Map<string, number>();
    for (const [index, task] of moving.entries()) {
      const result = planGroupChange(request, task, group, changes[index]!);
      if (result.denied) return { allowed: false, reason: result.denied };
      if (result.preview) previews.set(result.preview, (previews.get(result.preview) ?? 0) + 1);
    }
    if (previews.size)
      lines.push(
        [...previews]
          .map(([preview, count]) =>
            moving.length === 1
              ? preview
              : preview + " · " + String(count) + (count === 1 ? " Task" : " Tasks"),
          )
          .join("; "),
      );
  }
  const changed = changes.filter((position) => Object.keys(position).length > 1);
  const changesProperty = changed.length > 0;
  if (ordering !== "manual") {
    if (!changesProperty)
      return { allowed: false, reason: `Sorted by ${TASK_ORDERING_LABELS[ordering]}` };
    return {
      allowed: true,
      positions: changed,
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
    !changesProperty &&
    nextOrder.length === ordered.length &&
    nextOrder.every(({ id }, i) => id === ordered[i]?.id)
  )
    return { allowed: true, positions: [], lines };
  let before = rest[index - 1]?.manualOrderKey;
  const after = rest[index]?.manualOrderKey;
  const positions = changes.map((change) => {
    const manualOrderKey = generateManualOrderKey(before, after);
    before = manualOrderKey;
    change.manualOrderKey = manualOrderKey;
    return change;
  });
  return { allowed: true, positions, lines };
}

function planGroupChange(
  request: TaskBoardMoveRequest,
  task: TaskRow,
  group: TaskBoardGroup,
  patch: TaskBoardPosition,
): { denied?: string; preview?: string } {
  const { dimension, value } = group;
  if (dimension === "status") {
    const byId = new Map(request.statuses.map((status) => [status.id, status]));
    const target = value === null ? undefined : byId.get(value);
    if (!target || !isCanonicalTaskStatus(target))
      return { denied: "Status is no longer available" };
    if (resolveTaskStatus(task.statusId, byId)?.id === target.id) return {};
    patch.statusId = target.id;
    return { preview: `Status \u2192 ${target.name}` };
  }
  if (dimension === "priority") {
    const priority = taskPrioritySchema.safeParse(value ?? "none");
    if (!priority.success) return { denied: "Priority is no longer available" };
    if (task.priority === priority.data) return {};
    patch.priority = priority.data;
    return { preview: `Priority \u2192 ${TASK_PRIORITY_LABELS[priority.data]}` };
  }
  if (dimension === "assignee") {
    if (sameAssignee(task.assignee, memberAssignee(value))) return {};
    const member = request.members?.find((member) => member.accountId === value);
    if (value !== null && (!member || !canBeTaskAssignee(member.role)))
      return { denied: "Assignee is no longer available" };
    patch.assignee = memberAssignee(value);
    return { preview: `Assignee \u2192 ${member?.name ?? "Unassigned"}` };
  }
  if (dimension === "project") {
    if (task.projectId === value) return {};
    if (task.parentTaskId !== null) return { denied: "A sub-task follows its parent's Project" };
    const project = value === null ? undefined : request.projects?.get(value);
    if (value !== null && (!project || project.deletedAt !== null))
      return { denied: "Project is no longer available" };
    if (project?.status === "completed" || project?.status === "canceled")
      return { denied: `Project is ${PROJECT_STATUS_LABELS[project.status]}` };
    patch.projectId = value;
    return { preview: `Project \u2192 ${project?.name ?? "No project"}` };
  }
  const labels = request.labels ?? new Map<string, TaskLabelRow>();
  const labelGroups = request.labelGroups ?? new Map<string, TaskLabelGroupRow>();
  const scope = dimension === "label" ? undefined : dimension.slice("label-group:".length);
  const target = value === null ? undefined : labels.get(value);
  const source = request.sourceGroups?.get(task.id);
  const sourceGroup = [source?.column, source?.lane].find(
    (group) => group?.dimension === dimension,
  );
  if (sourceGroup && sourceGroup.value === value) return {};
  if (
    value !== null &&
    (!target ||
      target.archivedAt !== null ||
      target.deletedAt !== null ||
      target.mergedIntoId !== null ||
      (scope !== undefined && target.groupId !== scope))
  )
    return { denied: "Label is no longer available" };
  const assigned = resolveTaskLabels(task.labelIds, labels, labelGroups);
  const current = sourceGroup?.value;
  const exclusive = target?.groupId != null && labelGroups.get(target.groupId)?.selection === "one";
  const removed = assigned.filter(
    ({ id, groupId }) =>
      id !== target?.id &&
      (id === current ||
        (!target && scope !== undefined && groupId === scope) ||
        (!target && !sourceGroup) ||
        (exclusive && groupId === target?.groupId)),
  );
  const added = target && !assigned.some(({ id }) => id === target.id) ? [target.id] : [];
  if (!removed.length && !added.length) return {};
  const names = removed.map(({ name }) => name).join(", ");
  const removeLabelIds = removed.map(({ id }) => id);
  const { nextIds } = planTaskLabelDiff(
    task.labelIds,
    { addLabelIds: added, removeLabelIds },
    labels,
    labelGroups,
  );
  if (resolveTaskLabels(nextIds, labels).length > TASK_LABEL_LIMIT)
    return { denied: TASK_LABEL_LIMIT_MESSAGE };
  if (added.length) patch.addLabelIds = [...(patch.addLabelIds ?? []), ...added];
  if (removed.length) patch.removeLabelIds = [...(patch.removeLabelIds ?? []), ...removeLabelIds];
  return {
    preview:
      target && added.length
        ? removed.length
          ? `Swap ${names} for ${target.name}`
          : `Add ${target.name}`
        : `Remove ${names}`,
  };
}
