import { useImperativeHandle, type ReactNode, type Ref, type RefObject } from "react";

import { useRem } from "../../ui/hooks/use-rem.ts";
import { TaskListCanvasRow, type TaskListRowView } from "./task-list-canvas-row.tsx";
import { ListCanvas, ListDragFeedback, ListDropCanvas } from "./task-list-drag-feedback.tsx";
import type { ListDragGap } from "./task-list-drag-layout.ts";
import {
  taskOccurrence,
  taskRowHeight,
  virtualItemKey,
  type VirtualListItem,
} from "./task-list-items.ts";
import { useKeptScroll } from "./use-kept-scroll.ts";
import { useTaskListVirtualizer } from "./use-task-list-virtualizer.ts";

export interface TaskListCanvasHandle {
  readonly scrollToTask: (occurrence: string) => void;
  readonly focus: () => void;
}

export interface TaskListCanvasSource {
  readonly handle?: Ref<TaskListCanvasHandle>;
  /** Items that set the row heights. Kept apart from `items`, so that a label preview measures nothing again. */
  readonly layout: readonly VirtualListItem[];
  readonly items: readonly VirtualListItem[];
  /** Names the list, so that it opens again where it was left. */
  readonly name: string;
  /** How many rows are drawn beyond each edge of the window. Fewer open the list sooner. */
  readonly spareRows: number;
}

/**
 * The scrolling element and the rows near its viewport. The virtualizer reads the element in a layout effect, so both
 * belong to one component. It renders on every row the list scrolls past, so it computes positions only and hands
 * each row values that keep their identity until the list itself changes.
 */
export function TaskListCanvas({
  source: { handle, layout, items, name, spareRows },
  scrollRef,
  gap,
  view,
  onScroll,
  children,
}: {
  readonly source: TaskListCanvasSource;
  readonly scrollRef: RefObject<HTMLElement | null>;
  readonly gap: ListDragGap | null;
  readonly view: TaskListRowView;
  readonly onScroll: () => void;
  /** Content below the rows. */
  readonly children: ReactNode;
}) {
  const rem = useRem();
  const { virtualRows, totalHeight, scrollToTask } = useTaskListVirtualizer(
    layout,
    spareRows,
    scrollRef,
  );
  useKeptScroll(scrollRef, () => `list:${name}`);
  useImperativeHandle(handle, () => ({
    scrollToTask,
    focus: () => scrollRef.current?.focus({ preventScroll: true }),
  }));

  const { move, moves } = view;
  const Canvas = move ? ListDropCanvas : ListCanvas;
  const indices = new Set(virtualRows.map(({ index }) => index));
  // The dragged row stays mounted while the list scrolls away from it.
  if (moves.dragId) {
    const sourceIndex = items.findIndex(
      (item) => item.kind === "task" && taskOccurrence(item) === moves.dragId,
    );
    if (sourceIndex >= 0) indices.add(sourceIndex);
  }
  // A large selection may open a gap taller than the virtualizer's overscan.
  if (gap) {
    const first = virtualRows[0]?.index ?? 0;
    const extra = Math.ceil(gap.size / taskRowHeight(rem));
    for (let index = Math.max(0, first - extra); index < first; index++) indices.add(index);
  }
  const targetRows = moves.placement
    ? moves.rows.filter((row) => row.columnId === moves.placement?.columnId)
    : [];

  return (
    <section
      ref={scrollRef}
      tabIndex={-1}
      aria-label="Task groups"
      data-task-board-dragging={moves.dragId ? "true" : undefined}
      onScroll={onScroll}
      className="min-h-0 flex-1 overflow-y-auto px-3 pt-0.5 pb-[calc(--spacing(6)+var(--waiting-card,0rem))] outline-none"
    >
      <Canvas height={totalHeight + (gap?.size ?? 0)}>
        <ListDragFeedback
          first={targetRows[0]}
          last={targetRows.at(-1)}
          gap={gap}
          allowed={view.active?.allowed === true}
        />
        {[...indices]
          .sort((a, b) => a - b)
          .map((index) => {
            const item = items[index];
            const row = moves.rows[index];
            if (!item || !row) return null;
            return (
              <TaskListCanvasRow
                key={item.kind === "task" ? taskOccurrence(item) : virtualItemKey(item, index)}
                item={item}
                index={index}
                top={row.start + (gap && index >= gap.index ? gap.size : 0)}
                columnId={row.columnId}
                view={view}
              />
            );
          })}
      </Canvas>
      {children}
    </section>
  );
}
