import {
  compareManualTaskOrder,
  planTaskBoardMove,
  type TaskBoardCell,
  type TaskBoardPosition,
  type TaskOrdering,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceMember, WorkspaceProject } from "@sigo/workspaces/contract";
import { useMemo, useState, type RefObject } from "react";

import type { TaskBoardColumn } from "./task-board-projection.ts";
import type { BoardPlacement } from "./task-board-selection.ts";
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
  const { sources, rows } = useMemo(() => {
    const sources = new Map<string, { task: TaskRow; column: TaskBoardColumn }>();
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
        if (column) sources.set(taskOccurrence(item), { task: item.task, column });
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
          return candidate.group.dimension === "status" && candidate.id === item.group.statusId;
        });
      }
      const size = itemRowHeight(item);
      rows.push({
        index,
        columnId: column?.id,
        start,
        size,
        ...(item.kind === "task" && item.depth === 0 && { taskId: item.task.id }),
      });
      start += size;
    }
    return { sources, rows };
  }, [flatItems, columns]);
  const [dragged, setDragged] = useState<readonly { task: TaskRow; column: TaskBoardColumn }[]>([]);
  const [dragId, setDragId] = useState<string | null>(null);
  const [placement, setPlacement] = useState<BoardPlacement | null>(null);
  const restoreFocus = useTaskMoveFocus(root, config?.scrollToTask);

  function plan(occurrenceId: string, target: BoardPlacement) {
    const source = sources.get(occurrenceId);
    const column = columns.find(({ id }) => id === target.columnId);
    if (!source || !column)
      return { allowed: false as const, reason: "Task is no longer available" };
    const moving = dragId === occurrenceId && dragged.length ? dragged : [source];
    const sourceGroups = new Map<string, TaskBoardCell>(
      moving.map(({ task, column }) => [task.id, { column: column.group }]),
    );
    return planTaskBoardMove({
      tasks: moving.map(({ task }) => task),
      sourceGroups,
      destination: {
        column: column.group,
        ...(target.beforeTaskId && { beforeTaskId: target.beforeTaskId }),
      },
      destinationTasks: column.tasks,
      statuses,
      ordering,
      canMutate,
      members,
      projects,
      ...(labels && { labels: labels.byId, labelGroups: labels.groups }),
    });
  }

  function lift(id: string) {
    const source = sources.get(id);
    if (!canMutate || !source || dragId) return undefined;
    const moving = new Map([[source.task.id, source]]);
    if (selection.ids.has(source.task.id)) {
      for (const [occurrence, candidate] of sources) {
        const taskId = candidate.task.id;
        if (taskId === source.task.id || !selection.ids.has(taskId)) continue;
        if (!moving.has(taskId) || selection.occurrences.get(taskId) === occurrence)
          moving.set(taskId, candidate);
      }
    }
    const tasks = [...moving.values()];
    if (ordering === "manual") tasks.sort((a, b) => compareManualTaskOrder(a.task, b.task));
    setDragged(tasks);
    setDragId(id);
    return new Set(moving.keys());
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
      if (focus) restoreFocus(occurrence);
      config.onBoardMove(positions);
    }
    setDragged([]);
    setDragId(null);
    setPlacement(null);
  }

  const keyboard = useTaskBoardKeyboard({
    cells: columns.map((column, index) => ({ ...column, columnIndex: index, laneIndex: 0 })),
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
    dragged,
    columns,
    dragId,
    lift,
    finish,
    setPlacement,
  };
}
