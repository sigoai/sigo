import type { TaskOrdering } from "@sigo/tasks/contract";
import { useRef, type Dispatch, type SetStateAction } from "react";

import type { DragLocation } from "../../ui/drag-and-drop.tsx";
import type { TaskBoardColumn } from "./task-board-projection.ts";
import {
  boardDragDestination,
  type BoardDragSelection,
  type BoardPlacement,
} from "./task-board-selection.ts";

export function useTaskBoardPointer({
  ordering,
  dragged,
  placement,
  columnsById,
  setPlacement,
}: {
  ordering: TaskOrdering;
  dragged: BoardDragSelection | null;
  placement: BoardPlacement | null;
  columnsById: ReadonlyMap<string, TaskBoardColumn>;
  setPlacement: Dispatch<SetStateAction<BoardPlacement | null>>;
}) {
  const pointer = useRef<DragLocation | null>(null);
  function destination(location: DragLocation) {
    return boardDragDestination(
      location,
      ordering,
      dragged,
      placement,
      columnsById.get(location.targetId ?? "")?.tasks,
    );
  }
  function onMove(location: DragLocation) {
    pointer.current = location;
    const next = destination(location);
    setPlacement((current) =>
      current?.columnId === next?.columnId && current?.beforeTaskId === next?.beforeTaskId
        ? current
        : next,
    );
  }
  function onScroll() {
    // A windowed column's logical neighbour changes even when the pointer stays still.
    if (pointer.current)
      requestAnimationFrame(() => {
        if (pointer.current) onMove(pointer.current);
      });
  }
  function end(location: DragLocation | undefined) {
    pointer.current = null;
    if (!location) return undefined;
    // Commit the displayed gap. Virtual measurement and scroll events can shift the DOM during drop.
    return placement?.columnId === location.targetId ? placement : destination(location);
  }
  return { onMove, onScroll, end };
}
