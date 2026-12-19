import type { BoardPlacement } from "./task-board-selection.ts";

export interface LogicalTaskCell {
  readonly id: string;
  readonly name: string;
  readonly columnIndex: number;
  readonly laneIndex: number;
  readonly tasks: readonly { readonly id: string }[];
}

export interface KeyboardMovePosition {
  readonly cellId: string;
  readonly index: number;
}

export function remainingTasks(cell: LogicalTaskCell, moving: ReadonlySet<string>) {
  return cell.tasks.filter(({ id }) => !moving.has(id));
}

export function keyboardPlacement(
  cells: readonly LogicalTaskCell[],
  moving: ReadonlySet<string>,
  position: KeyboardMovePosition,
): BoardPlacement {
  const cell = cells.find(({ id }) => id === position.cellId);
  const before = cell && remainingTasks(cell, moving)[position.index];
  return { columnId: position.cellId, ...(before && { beforeTaskId: before.id }) };
}

export function keyboardMovePosition(
  cells: readonly LogicalTaskCell[],
  moving: ReadonlySet<string>,
  position: KeyboardMovePosition,
  key: string,
  manual: boolean,
): KeyboardMovePosition {
  const cell = cells.find(({ id }) => id === position.cellId);
  if (!cell) return position;
  const horizontal = key === "ArrowLeft" || key === "ArrowRight";
  const step = key === "ArrowLeft" || key === "ArrowUp" ? -1 : 1;
  const index = position.index + step;
  if (!horizontal && manual && index >= 0 && index <= remainingTasks(cell, moving).length)
    return { cellId: cell.id, index };
  const target = cells.find(
    (candidate) =>
      candidate.columnIndex === cell.columnIndex + (horizontal ? step : 0) &&
      candidate.laneIndex === cell.laneIndex + (horizontal ? 0 : step),
  );
  if (!target) return position;
  const length = remainingTasks(target, moving).length;
  return {
    cellId: target.id,
    index: horizontal ? Math.min(position.index, length) : step < 0 ? length : 0,
  };
}
