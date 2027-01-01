import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import type { TaskRow } from "@sigo/tasks/contract";

import type { TaskBoardColumn } from "./task-board-projection.ts";
import type { TaskListRowOrder } from "./use-task-list-rows.ts";

// The list that a Task was opened from (DeskTaskDetail board, decision 0273). It lives as long as the window: an
// address that was opened from a link has no list.

interface TaskSourceList {
  readonly workspaceId: string;
  /** As the list stood when the Task was opened, so that a Task which leaves it does not change the numbers. */
  readonly taskIds: readonly string[];
}

export type TaskStep = "previous" | "next";

/** Where a Task is in the list, and the Tasks beside it. */
export interface TaskPlace {
  readonly position: number;
  readonly total: number;
  readonly previous: TaskRow | undefined;
  readonly next: TaskRow | undefined;
}

const opened = createStore<TaskSourceList | null>(() => null, { register: true });

/** A Task can stand in a list more than once, under each of its labels. Its first place counts. */
export function keepTaskSourceList(
  workspaceId: string,
  /** The rows of a list, or the columns of a board from left to right. */
  list: Pick<TaskListRowOrder, "visibleTaskIds"> | readonly TaskBoardColumn[],
): void {
  const taskIds =
    "visibleTaskIds" in list
      ? list.visibleTaskIds
      : list.flatMap(({ tasks }) => tasks.map(({ id }) => id));
  opened.setState({ workspaceId, taskIds: [...new Set(taskIds)] }, true);
}

/** Deleted Tasks are not counted. Undefined when the Task was not opened from a list. */
export function taskPlaceIn(
  taskIds: readonly string[],
  taskId: string,
  rows: readonly TaskRow[],
): TaskPlace | undefined {
  const live = new Map(rows.filter((row) => row.deletedAt === null).map((row) => [row.id, row]));
  const listed = taskIds.flatMap((id) => live.get(id) ?? []);
  const index = listed.findIndex(({ id }) => id === taskId);
  if (index < 0) return undefined;
  return {
    position: index + 1,
    total: listed.length,
    previous: listed[index - 1],
    next: listed[index + 1],
  };
}

export function useTaskPlace(
  workspaceId: string,
  taskId: string,
  rows: readonly TaskRow[],
): TaskPlace | undefined {
  const list = useStore(opened, (state) => state);
  return list?.workspaceId === workspaceId ? taskPlaceIn(list.taskIds, taskId, rows) : undefined;
}

const stepped = createStore<{ readonly taskId: string; readonly step: TaskStep } | null>(
  () => null,
  { register: true },
);

/** Every Task has a page of its own, so the button that was pressed is another one on the next page. */
export function keepStepButton(taskId: string, step: TaskStep | undefined): void {
  stepped.setState(step ? { taskId, step } : null, true);
}

/** The button that led to this page. */
export function useStepButton(taskId: string): TaskStep | undefined {
  return useStore(stepped, (state) => (state?.taskId === taskId ? state.step : undefined));
}
