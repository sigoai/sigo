import type { TaskBoardMovePlan, TaskBoardPosition, TaskOrdering } from "@sigo/tasks/contract";
import { useState, type KeyboardEvent } from "react";

import {
  keyboardMovePosition,
  keyboardPlacement,
  remainingTasks,
  type KeyboardMovePosition,
  type LogicalTaskCell,
} from "./task-board-keyboard.ts";
import type { BoardPlacement } from "./task-board-selection.ts";

interface LiftedTask {
  readonly occurrenceId: string;
  readonly taskId: string;
  readonly name: string;
  readonly movingIds: ReadonlySet<string>;
  readonly position: KeyboardMovePosition;
  readonly initialPosition: KeyboardMovePosition;
}

export function useTaskBoardKeyboard({
  cells,
  ordering,
  plan,
  onLift,
  onPlacement,
  onFinish,
}: {
  cells: readonly LogicalTaskCell[];
  ordering: TaskOrdering;
  plan: (id: string, placement: BoardPlacement) => TaskBoardMovePlan;
  onLift: (id: string, element: HTMLElement) => ReadonlySet<string> | undefined;
  onPlacement: (placement: BoardPlacement) => void;
  onFinish: (positions: readonly TaskBoardPosition[], taskId: string, cellId: string) => void;
}) {
  const [lifted, setLifted] = useState<LiftedTask | null>(null);
  const [announcement, setAnnouncement] = useState("");

  function cancel() {
    if (!lifted) return;
    setLifted(null);
    setAnnouncement("Move canceled.");
    onFinish([], lifted.taskId, lifted.position.cellId);
  }

  function describe(position: KeyboardMovePosition, movingIds: ReadonlySet<string>) {
    const target = cells.find(({ id }) => id === position.cellId);
    if (!target) return "Target unavailable";
    if (ordering !== "manual") return target.name;
    return `${target.name}, position ${position.index + 1} of ${remainingTasks(target, movingIds).length + movingIds.size}`;
  }

  function onKeyDown(
    event: KeyboardEvent<HTMLElement>,
    source: { occurrenceId: string; taskId: string; cellId: string; name: string },
  ) {
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229
    )
      return;
    if (!lifted) {
      if (event.key !== " " || event.altKey || event.shiftKey || event.ctrlKey || event.metaKey)
        return;
      const cell = cells.find(({ id }) => id === source.cellId);
      if (!cell) return;
      const movingIds = onLift(source.occurrenceId, event.currentTarget);
      if (!movingIds) return;
      event.preventDefault();
      event.stopPropagation();
      const taskIndex = cell.tasks.findIndex(({ id }) => id === source.taskId);
      const index = cell.tasks.slice(0, taskIndex).filter(({ id }) => !movingIds.has(id)).length;
      const position = { cellId: source.cellId, index };
      setLifted({ ...source, movingIds, position, initialPosition: position });
      onPlacement(keyboardPlacement(cells, movingIds, position));
      setAnnouncement(
        `Picked up ${source.name}. Use arrow keys to move, Enter to drop, or Escape to cancel.`,
      );
      return;
    }
    if (lifted.occurrenceId !== source.occurrenceId) return;
    if (event.key === "Tab") {
      cancel();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") {
      cancel();
      return;
    }
    if (event.key === "Enter") {
      if (
        lifted.position.cellId === lifted.initialPosition.cellId &&
        lifted.position.index === lifted.initialPosition.index
      ) {
        setLifted(null);
        setAnnouncement("Dropped in place.");
        onFinish([], lifted.taskId, lifted.position.cellId);
        return;
      }
      const result = plan(
        lifted.occurrenceId,
        keyboardPlacement(cells, lifted.movingIds, lifted.position),
      );
      if (!result.allowed) {
        setAnnouncement(result.reason);
        return;
      }
      setAnnouncement(`Dropped ${lifted.name} in ${describe(lifted.position, lifted.movingIds)}.`);
      setLifted(null);
      onFinish(result.positions, lifted.taskId, lifted.position.cellId);
      return;
    }
    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
    const next = keyboardMovePosition(
      cells,
      lifted.movingIds,
      lifted.position,
      event.key,
      ordering === "manual",
    );
    if (next.cellId === lifted.position.cellId && next.index === lifted.position.index) return;
    const placement = keyboardPlacement(cells, lifted.movingIds, next);
    const result = plan(lifted.occurrenceId, placement);
    setLifted({ ...lifted, position: next });
    onPlacement(placement);
    setAnnouncement(
      result.allowed ? `Moved to ${describe(next, lifted.movingIds)}.` : result.reason,
    );
  }

  return { lifted, announcement, onKeyDown, cancel };
}
