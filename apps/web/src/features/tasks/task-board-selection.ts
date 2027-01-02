import {
  compareManualTaskOrder,
  planTaskBoardMove,
  type TaskBoardMoveRequest,
  type TaskBoardCell,
  type TaskOrdering,
  type TaskRow,
} from "@sigo/tasks/contract";

import type { DragLocation } from "../../ui/drag-and-drop.tsx";
import {
  taskBoardOccurrenceId,
  type TaskBoardColumn,
  type TaskBoardLane,
} from "./task-board-projection.ts";
import type { useTaskListSelection } from "./use-task-list-selection.ts";

export type TaskBoardSelection = ReturnType<typeof useTaskListSelection>;

export interface BoardTaskOccurrence {
  readonly id: string;
  readonly task: TaskRow;
  readonly columnId: string;
}

export function boardTaskOccurrences(columns: readonly TaskBoardColumn[]): BoardTaskOccurrence[] {
  return columns.flatMap((column) =>
    column.tasks.map((task) => ({
      id: taskBoardOccurrenceId(task.id, column),
      task,
      columnId: column.id,
    })),
  );
}

/** The cards of the open lanes and columns, from left to right and down each column. */
export function visibleBoardOccurrences(
  columns: readonly TaskBoardColumn[],
  lanes: readonly TaskBoardLane[] | undefined,
  collapsedLanes: ReadonlySet<string>,
  isOpen: (column: TaskBoardColumn) => boolean,
): BoardTaskOccurrence[] {
  const cells = lanes
    ? lanes.filter(({ header }) => !collapsedLanes.has(header.id)).flatMap(({ cells }) => cells)
    : columns;
  return boardTaskOccurrences(cells.filter(isOpen));
}

export interface BoardDragSelection {
  readonly id: string;
  readonly occurrences: readonly BoardTaskOccurrence[];
  readonly taskIds: ReadonlySet<string>;
  readonly height: number;
}

export interface BoardPlacement {
  readonly columnId: string;
  readonly beforeTaskId?: string;
}

export function planBoardOccurrenceMove({
  source,
  moving,
  destination,
  tasksById,
  columnsById,
  target,
  ...request
}: Omit<TaskBoardMoveRequest, "tasks" | "sourceGroups" | "destination" | "destinationTasks"> & {
  source: BoardTaskOccurrence | undefined;
  moving: readonly BoardTaskOccurrence[] | undefined;
  destination: TaskBoardColumn | undefined;
  tasksById: ReadonlyMap<string, TaskRow>;
  columnsById: ReadonlyMap<string, TaskBoardColumn>;
  target: BoardPlacement;
}) {
  if (!source || !destination)
    return { allowed: false as const, reason: "Task is no longer available" };
  const tasks: TaskRow[] = [];
  const sourceGroups = new Map<string, TaskBoardCell>();
  for (const occurrence of moving ?? [source]) {
    const task = tasksById.get(occurrence.task.id);
    const column = columnsById.get(occurrence.columnId);
    if (!task || !column) return { allowed: false as const, reason: "Task is no longer available" };
    tasks.push(task);
    sourceGroups.set(task.id, { column: column.group, ...(column.lane && { lane: column.lane }) });
  }
  return planTaskBoardMove({
    ...request,
    tasks,
    sourceGroups,
    destination: {
      column: destination.group,
      ...(destination.lane && { lane: destination.lane }),
      ...(target.beforeTaskId && { beforeTaskId: target.beforeTaskId }),
    },
    destinationTasks: destination.tasks,
  });
}

export function boardDragDestination(
  location: DragLocation,
  ordering: TaskOrdering,
  dragged: BoardDragSelection | null,
  placement: BoardPlacement | null,
  tasks?: readonly Pick<TaskRow, "id">[],
): BoardPlacement | null {
  if (!location.targetId || !location.targetElement) return null;
  if (ordering !== "manual") return { columnId: location.targetId };
  const cards = Array.from(
    location.targetElement.querySelectorAll<HTMLElement>("[data-task-board-card]"),
  );
  const gap = location.targetElement.querySelector<HTMLElement>("[data-active-board-gap]");
  const bounds = gap?.getBoundingClientRect();
  if (
    placement?.columnId === location.targetId &&
    bounds &&
    location.y >= bounds.top &&
    location.y <= bounds.bottom
  )
    return placement;
  const eligible = cards.filter((card) => !dragged?.taskIds.has(card.dataset.taskId ?? ""));
  let before = eligible.find((card) => {
    const rect = card.getBoundingClientRect();
    return location.y < rect.top + rect.height / 2;
  })?.dataset.taskId;
  if (!before && tasks && eligible.length > 0) {
    const last = eligible.at(-1)?.dataset.taskId;
    const index = tasks.findIndex((task) => task.id === last);
    if (index >= 0)
      before = tasks.slice(index + 1).find((task) => !dragged?.taskIds.has(task.id))?.id;
  }
  return { columnId: location.targetId, ...(before && { beforeTaskId: before }) };
}

export function boardCardSelection(
  selection: TaskBoardSelection | undefined,
  occurrence: BoardTaskOccurrence,
  visible: readonly BoardTaskOccurrence[],
) {
  if (!selection?.enabled) return undefined;
  return {
    checked: selection.ids.has(occurrence.task.id),
    toggle: (range: boolean) =>
      selection.toggleRow(occurrence.task.id, range, occurrence.id, {
        visibleTaskIds: visible.map(({ task }) => task.id),
        visibleOccurrences: visible.map(({ id }) => id),
        idsByOccurrence: new Map(visible.map(({ id, task }) => [id, task.id])),
      }),
  };
}

/** Snapshot one source occurrence per selected Task, independent of gesture order. */
export function liftBoardSelection(
  id: string,
  projected: readonly BoardTaskOccurrence[],
  selection: TaskBoardSelection | undefined,
  ordering: TaskOrdering,
  root: HTMLElement | null,
  bounds: DOMRect | undefined,
): BoardDragSelection | null {
  const source = projected.find((occurrence) => occurrence.id === id);
  if (!source) return null;
  const occurrences = selectedBoardOccurrences(source, projected, selection, ordering);
  if (!occurrences) return null;
  const taskIds = new Set(occurrences.map(({ task }) => task.id));
  const heights = new Map<string, number>();
  let gap = 0;
  for (const card of root?.querySelectorAll<HTMLElement>("[data-task-board-card]") ?? []) {
    const occurrenceId = card.dataset.taskBoardCard;
    if (!occurrenceId || !taskIds.has(card.dataset.taskId ?? "")) continue;
    heights.set(occurrenceId, card.getBoundingClientRect().height);
    if (occurrenceId === id && card.parentElement)
      gap = Number.parseFloat(getComputedStyle(card.parentElement).rowGap) || 0;
  }
  const height = occurrences.reduce(
    (sum, occurrence) => sum + (heights.get(occurrence.id) ?? bounds?.height ?? 0),
    gap * Math.max(0, occurrences.length - 1),
  );
  return { id, occurrences, taskIds, height };
}

export function selectedBoardOccurrences(
  source: BoardTaskOccurrence,
  projected: readonly BoardTaskOccurrence[],
  selection: TaskBoardSelection | undefined,
  ordering: TaskOrdering,
): BoardTaskOccurrence[] | null {
  const taskIds = selection?.ids.has(source.task.id) ? selection.ids : new Set([source.task.id]);
  if (taskIds.size > 500) return null;
  const byTaskId = new Map<string, BoardTaskOccurrence>();
  for (const occurrence of projected) {
    const taskId = occurrence.task.id;
    if (!taskIds.has(taskId)) continue;
    if (!byTaskId.has(taskId) || selection?.occurrences.get(taskId) === occurrence.id)
      byTaskId.set(taskId, occurrence);
  }
  // The occurrence grabbed by the pointer determines its label to swap.
  byTaskId.set(source.task.id, source);
  if (byTaskId.size !== taskIds.size) return null;
  const occurrences = [...byTaskId.values()];
  if (ordering === "manual") occurrences.sort((a, b) => compareManualTaskOrder(a.task, b.task));

  return occurrences;
}

export function boardEdgeSelectionGroups(
  moving: readonly BoardTaskOccurrence[],
  columnsById: ReadonlyMap<string, TaskBoardColumn>,
) {
  const idsByColumn = new Map<string, Set<string>>();
  for (const occurrence of moving) {
    const ids = idsByColumn.get(occurrence.columnId) ?? new Set<string>();
    ids.add(occurrence.task.id);
    idsByColumn.set(occurrence.columnId, ids);
  }
  return [...idsByColumn].flatMap(([id, ids]) => {
    const cell = columnsById.get(id);
    return cell ? [{ tasks: cell.tasks, ids }] : [];
  });
}
