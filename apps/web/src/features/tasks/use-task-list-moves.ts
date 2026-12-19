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
import { useState, type RefObject } from "react";

import type { TaskBoardColumn } from "./task-board-projection.ts";
import type { BoardPlacement } from "./task-board-selection.ts";
import { useTaskMoveFocus } from "./task-keyboard-feedback.tsx";
import type { WorkspaceTaskLabels } from "./task-label-controls.tsx";
import { taskOccurrence, type VirtualListItem } from "./task-list-items.ts";
import { useTaskBoardKeyboard } from "./use-task-board-keyboard.ts";
import type { useTaskListSelection } from "./use-task-list-selection.ts";

export interface TaskListMoveConfig {
  columns: readonly TaskBoardColumn[];
  ordering: TaskOrdering;
  scrollToTask: (id: string) => void;
  onBoardMove: (positions: readonly TaskBoardPosition[]) => void;
  expandClosed: (id: string) => void;
}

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
  const columns = config?.columns ?? [];
  const ordering = config?.ordering ?? "priority";
  const sources = new Map<string, { task: TaskRow; column: TaskBoardColumn }>();
  for (const item of flatItems) {
    if (item.kind !== "task") continue;
    const column = columns.find(
      (candidate) =>
        candidate.tasks.some(({ id }) => id === item.task.id) &&
        (!item.section || (candidate.label?.id ?? null) === (item.section.label?.id ?? null)),
    );
    if (column) sources.set(taskOccurrence(item), { task: item.task, column });
  }
  const [dragged, setDragged] = useState<readonly { task: TaskRow; column: TaskBoardColumn }[]>([]);
  const [placement, setPlacement] = useState<BoardPlacement | null>(null);
  const restoreFocus = useTaskMoveFocus(root, config?.scrollToTask);

  function plan(occurrenceId: string, target: BoardPlacement) {
    const source = sources.get(occurrenceId);
    const column = columns.find(({ id }) => id === target.columnId);
    if (!source || !column)
      return { allowed: false as const, reason: "Task is no longer available" };
    const moving = dragged.length ? dragged : [source];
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

  const keyboard = useTaskBoardKeyboard({
    cells: columns.map((column, index) => ({ ...column, columnIndex: index, laneIndex: 0 })),
    ordering,
    plan,
    onLift(id) {
      const source = sources.get(id);
      if (!canMutate || !source) return undefined;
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
      return new Set(moving.keys());
    },
    onPlacement: setPlacement,
    onFinish(positions, taskId, columnId) {
      if (positions.length && config) {
        const column = columns.find(({ id }) => id === columnId);
        if (column?.status) config.expandClosed(column.status.id);
        const labelId = column?.label?.id ?? "";
        const occurrence = column?.group.dimension.startsWith("label")
          ? String(labelId.length) + ":" + labelId + taskId
          : taskId;
        restoreFocus(occurrence);
        config.onBoardMove(positions);
      }
      setDragged([]);
      setPlacement(null);
    },
  });
  return { keyboard, sources, plan, placement, dragged, columns };
}
