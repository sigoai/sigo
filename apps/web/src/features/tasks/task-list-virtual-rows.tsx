import { useRef } from "react";

import { DragSurface, type DragLocation } from "../../ui/drag-and-drop.tsx";
import { useRem } from "../../ui/hooks/use-rem.ts";
import { TaskKeyboardFeedback } from "./task-keyboard-feedback.tsx";
import { TaskListItemRow, type TaskListRowView } from "./task-list-canvas-row.tsx";
import { TaskListCanvas, type TaskListCanvasSource } from "./task-list-canvas.tsx";
import { ListCompletedFooter, ListDragOverlay } from "./task-list-drag-feedback.tsx";
import { listDragDestination, listDragGap } from "./task-list-drag-layout.ts";
import { taskOccurrence, taskRowHeight } from "./task-list-items.ts";
import { useTaskListMoves, type TaskListMoveConfig } from "./use-task-list-moves.ts";

interface TaskListVirtualRowsProps extends Pick<
  TaskListRowView,
  "rowState" | "display" | "actions" | "selection" | "shared"
> {
  readonly canvas: TaskListCanvasSource;
  readonly move?: TaskListMoveConfig;
  readonly completedFooter?:
    | { readonly count: number; readonly shown: boolean; readonly toggle: () => void }
    | undefined;
}

/** The scrolling Task list and its drag and drop. Scrolling renders only the `TaskListCanvas` inside it. */
export function TaskListVirtualRows({
  canvas,
  rowState,
  display,
  actions,
  selection,
  shared,
  completedFooter,
  move,
}: TaskListVirtualRowsProps) {
  const scrollRef = useRef<HTMLElement>(null);
  const rem = useRem();
  const moves = useTaskListMoves({
    config: move,
    flatItems: canvas.items,
    root: scrollRef,
    selection,
    canMutate: shared.canMutate,
    statuses: shared.statuses,
    members: shared.members,
    projects: display.projectsById,
    labels: shared.labels,
  });
  const movingIds = new Set(moves.dragged.map(({ task }) => task.id));
  const ordering = move?.ordering ?? "priority";
  const active =
    moves.dragId && moves.placement ? moves.plan(moves.dragId, moves.placement) : undefined;
  const gap =
    moves.placement && active?.allowed && active.positions.length && ordering === "manual"
      ? listDragGap(moves.rows, moves.placement, taskRowHeight(rem) * moves.dragged.length)
      : null;
  const view: TaskListRowView = {
    rowState,
    display,
    actions,
    selection,
    shared,
    move,
    moves,
    ordering,
    movingIds,
    movingColumns: new Set(moves.dragged.map(({ column }) => column.id)),
    active,
  };
  const pointer = useRef<DragLocation | null>(null);

  function destination(location: DragLocation) {
    const root = scrollRef.current;
    const canvas = root?.querySelector("[data-task-list-canvas]");
    if (!root || !canvas) return null;
    const bounds = root.getBoundingClientRect();
    if (
      location.x < bounds.left ||
      location.x >= bounds.right ||
      location.y < bounds.top ||
      location.y >= bounds.bottom
    )
      return null;
    return listDragDestination(
      moves.rows,
      location.y - canvas.getBoundingClientRect().top,
      movingIds,
      ordering,
      gap,
    );
  }

  function updatePlacement(location: DragLocation) {
    const next = destination(location);
    moves.setPlacement((current) =>
      current?.columnId === next?.columnId && current?.beforeTaskId === next?.beforeTaskId
        ? current
        : next,
    );
  }

  const list = (
    <TaskListCanvas
      source={canvas}
      scrollRef={scrollRef}
      gap={gap}
      view={view}
      onScroll={() => {
        if (pointer.current) updatePlacement(pointer.current);
      }}
    >
      {completedFooter && <ListCompletedFooter {...completedFooter} />}
      <TaskKeyboardFeedback
        {...{ name: moves.keyboard.lifted?.name, announcement: moves.keyboard.announcement }}
      />
    </TaskListCanvas>
  );
  // Nothing can be dragged without somewhere to go, and a list opens sooner without the parts for it.
  if (!move) return list;

  return (
    <DragSurface
      onStart={(id) => {
        moves.lift(id);
      }}
      onMove={(location) => {
        pointer.current = location;
        updatePlacement(location);
      }}
      onEnd={(location) => {
        const target = location && destination(location);
        const result =
          location && target && moves.dragId === location.sourceId
            ? moves.plan(location.sourceId, target)
            : undefined;
        pointer.current = null;
        moves.finish(
          result?.allowed ? result.positions : [],
          moves.dragged[0]?.task.id ?? "",
          target?.columnId ?? "",
          false,
        );
      }}
      overlay={(id) => {
        const item = canvas.items.find(
          (candidate) => candidate.kind === "task" && taskOccurrence(candidate) === id,
        );
        return (
          item?.kind === "task" && (
            <ListDragOverlay count={movingIds.size}>
              <TaskListItemRow item={item} view={view} preview />
            </ListDragOverlay>
          )
        );
      }}
    >
      {list}
    </DragSurface>
  );
}
