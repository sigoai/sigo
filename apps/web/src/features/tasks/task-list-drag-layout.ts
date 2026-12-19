import type { TaskOrdering } from "@sigo/tasks/contract";

import type { BoardPlacement } from "./task-board-selection.ts";

export interface ListDragRow {
  readonly index: number;
  readonly columnId: string | undefined;
  readonly taskId?: string;
  readonly start: number;
  readonly size: number;
}

export interface ListDragGap {
  readonly index: number;
  readonly start: number;
  readonly size: number;
  readonly placement: BoardPlacement;
}

export function listDragGap(
  rows: readonly ListDragRow[],
  placement: BoardPlacement,
  size: number,
): ListDragGap | null {
  const group = rows.filter(({ columnId }) => columnId === placement.columnId);
  const last = group.at(-1);
  if (!last) return null;
  const before = group.find(({ taskId }) => taskId && taskId === placement.beforeTaskId);
  return {
    index: before?.index ?? last.index + 1,
    start: before?.start ?? last.start + last.size,
    size,
    placement,
  };
}

export function listDragDestination(
  rows: readonly ListDragRow[],
  y: number,
  moving: ReadonlySet<string>,
  ordering: TaskOrdering,
  gap: ListDragGap | null,
): BoardPlacement | null {
  if (gap && y >= gap.start && y < gap.start + gap.size) return gap.placement;
  const offset = gap && y >= gap.start + gap.size ? y - gap.size : y;
  const row = rows.find(({ start, size }) => offset >= start && offset < start + size);
  if (!row?.columnId) return null;
  const columnId = row.columnId;
  if (ordering !== "manual") return { columnId };
  const before = rows.find(
    (candidate) =>
      candidate.columnId === columnId &&
      candidate.taskId &&
      !moving.has(candidate.taskId) &&
      offset < candidate.start + candidate.size / 2,
  );
  return { columnId, ...(before?.taskId && { beforeTaskId: before.taskId }) };
}
