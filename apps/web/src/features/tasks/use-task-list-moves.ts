import {
  type TaskBoardPosition,
  type TaskOrdering,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceMember, WorkspaceProject } from "@sigo/workspaces/contract";
import { useState, type RefObject } from "react";

import { useRem } from "../../ui/hooks/use-rem.ts";
import type { TaskBoardColumn } from "./task-board-projection.ts";
import {
  planBoardOccurrenceMove,
  selectedBoardOccurrences,
  type BoardPlacement,
  type BoardTaskOccurrence,
} from "./task-board-selection.ts";
import { useTaskMoveFocus } from "./task-keyboard-feedback.tsx";
import type { WorkspaceTaskLabels } from "./task-label-controls.tsx";
import type { ListDragRow } from "./task-list-drag-layout.ts";
import { itemRowHeight, taskOccurrence, type VirtualListItem } from "./task-list-items.ts";
import { useTaskBoardKeyboard } from "./use-task-board-keyboard.ts";
import type { useTaskListSelection } from "./use-task-list-selection.ts";

export interface TaskListMoveConfig {
  columns: readonly TaskBoardColumn[];
  ordering: TaskOrdering;
  scrollToTask: (id: string) => void;
  onBoardMove: (positions: readonly TaskBoardPosition[]) => void;
  expandClosed: (id: string) => void;
  onSwitchToManual?: () => void;
}

const EMPTY_COLUMNS: readonly TaskBoardColumn[] = [];

export function useTaskListMoves({
  config,
  flatItems,
  root,
  selection,
  canMutate,
  statuses,
  members,
  projects,
  labels,
}: {
  config: TaskListMoveConfig | undefined;
  flatItems: readonly VirtualListItem[];
  root: RefObject<HTMLElement | null>;
  selection: ReturnType<typeof useTaskListSelection>;
  canMutate: boolean;
  statuses: readonly TaskStatusRow[];
  members: readonly WorkspaceMember[];
  projects: ReadonlyMap<string, WorkspaceProject>;
  labels: WorkspaceTaskLabels | undefined;
}) {
  const columns = config?.columns ?? EMPTY_COLUMNS;
  const ordering = config?.ordering ?? "priority";
  const rem = useRem();
  const { sources, rows, eligible } = projectListMoveRows(flatItems, columns, rem);
  const [dragged, setDragged] = useState<readonly BoardTaskOccurrence[]>([]);
  const [dragId, setDragId] = useState<string | null>(null);
  const [placement, setPlacement] = useState<BoardPlacement | null>(null);
  const { moveFocus: restoreFocus } = useTaskMoveFocus(
    root,
    config?.scrollToTask,
    (taskId) => eligible.find(({ task }) => task.id === taskId)?.id,
  );
  const columnsById = new Map(columns.map((column) => [column.id, column]));
  const tasksById = new Map(
    columns.flatMap((column) => column.tasks.map((task) => [task.id, task] as const)),
  );

  function plan(occurrenceId: string, target: BoardPlacement) {
    const source = sources.get(occurrenceId);
    const column = columnsById.get(target.columnId);
    if (!source || !column)
      return { allowed: false as const, reason: "Task is no longer available" };
    return planBoardOccurrenceMove({
      source: { id: occurrenceId, task: source.task, columnId: source.column.id },
      moving: dragId === occurrenceId && dragged.length ? dragged : undefined,
      destination: column,
      tasksById,
      columnsById,
      target,
      statuses,
      ordering,
      canMutate,
      members,
      projects,
      ...(labels && { labels: labels.byId, labelGroups: labels.groups }),
    });
  }

  function lift(id: string) {
    const source = eligible.find((occurrence) => occurrence.id === id);
    if (!canMutate || !source || dragId) return undefined;
    const moving = selectedBoardOccurrences(source, eligible, selection, ordering);
    if (!moving) return undefined;
    setDragged(moving);
    setDragId(id);
    return new Set(moving.map(({ task }) => task.id));
  }

  function finish(
    positions: readonly TaskBoardPosition[],
    taskId: string,
    columnId: string,
    focus = true,
  ) {
    if (positions.length && config) {
      const column = columns.find(({ id }) => id === columnId);
      if (column?.status) config.expandClosed(column.status.id);
      const labelId = column?.label?.id ?? "";
      const occurrence = column?.group.dimension.startsWith("label")
        ? String(labelId.length) + ":" + labelId + taskId
        : taskId;
      if (focus) restoreFocus({ occurrence, taskId });
      config.onBoardMove(positions);
    }
    setDragged([]);
    setDragId(null);
    setPlacement(null);
  }

  const visibleColumnIds = [
    ...new Set(rows.flatMap((row) => (row.columnId ? [row.columnId] : []))),
  ];
  const keyboard = useTaskBoardKeyboard({
    cells: visibleColumnIds.flatMap((id, index) => {
      const column = columnsById.get(id);
      if (!column) return [];
      const visibleIds = new Set(
        eligible.filter((occurrence) => occurrence.columnId === id).map(({ task }) => task.id),
      );
      return [
        {
          ...column,
          tasks: visibleIds.size
            ? column.tasks.filter((task) => visibleIds.has(task.id))
            : column.tasks,
          columnIndex: index,
          laneIndex: 0,
        },
      ];
    }),
    ordering,
    plan,
    onLift: lift,
    onPlacement: setPlacement,
    onFinish: finish,
  });
  return {
    keyboard,
    sources,
    rows,
    plan,
    placement,
    dragged: dragged.flatMap((occurrence) => {
      const column = columnsById.get(occurrence.columnId);
      return column ? [{ task: tasksById.get(occurrence.task.id) ?? occurrence.task, column }] : [];
    }),
    columns,
    dragId,
    lift,
    finish,
    setPlacement,
  };
}

function projectListMoveRows(
  flatItems: readonly VirtualListItem[],
  columns: readonly TaskBoardColumn[],
  rem: number,
) {
  const sources = new Map<string, { task: TaskRow; column: TaskBoardColumn }>();
  const eligible: BoardTaskOccurrence[] = [];
  const columnsByTask = new Map<string, TaskBoardColumn[]>();
  for (const column of columns) {
    for (const task of column.tasks) {
      const memberships = columnsByTask.get(task.id) ?? [];
      memberships.push(column);
      columnsByTask.set(task.id, memberships);
    }
  }
  const rows: ListDragRow[] = [];
  let start = 0;
  for (const [index, item] of flatItems.entries()) {
    let column: TaskBoardColumn | undefined;
    if (item.kind === "task") {
      column = columnsByTask
        .get(item.task.id)
        ?.find(
          (candidate) =>
            !item.section || (candidate.label?.id ?? null) === (item.section.label?.id ?? null),
        );
      if (column) {
        const id = taskOccurrence(item);
        sources.set(id, { task: item.task, column });
        if (item.depth === 0) eligible.push({ id, task: item.task, columnId: column.id });
      }
    } else {
      column = columns.find((candidate) => {
        if (item.kind === "property-header") return candidate.id === item.column.id;
        if (item.kind === "project-header")
          return (
            candidate.group.dimension === "project" &&
            candidate.group.value === (item.project?.id ?? null)
          );
        if (item.kind === "label-header")
          return (
            candidate.group.dimension.startsWith("label") &&
            candidate.group.value === (item.section.label?.id ?? null)
          );
        // `Updates` has no columns to move a Task between.
        if (item.kind === "updates-header" || item.kind === "document") return false;
        return candidate.group.dimension === "status" && candidate.id === item.group.statusId;
      });
    }
    const size = itemRowHeight(item, rem);
    rows.push({
      index,
      columnId: column?.id,
      start,
      size,
      ...(item.kind === "task" && item.depth === 0 && { taskId: item.task.id }),
    });
    start += size;
  }
  return { sources, rows, eligible };
}
