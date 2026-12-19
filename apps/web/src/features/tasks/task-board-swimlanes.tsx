import type { TaskStatusRow, TaskBoardMovePlan } from "@sigo/tasks/contract";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";

import { cn } from "../../ui/index.ts";
import {
  BoardColumnHeader,
  BoardColumnHeading,
  BoardClosedColumns,
  CollapsedDropColumn,
  isClosed,
} from "./task-board-column.tsx";
import type { TaskBoardColumn, TaskBoardLane } from "./task-board-projection.ts";
import type { useTaskBoardPan } from "./use-task-board-pan.ts";

interface SwimlanesProps {
  lanes: readonly TaskBoardLane[];
  columns: readonly TaskBoardColumn[];
  collapsedColumns: ReadonlySet<string>;
  collapsedLanes: ReadonlySet<string>;
  keyboardTarget: string | undefined;
  activeId: string | undefined;
  statuses: readonly TaskStatusRow[];
  memberNameById: ReadonlyMap<string, string>;
  onToggleLane: (id: string) => void;
  onToggleColumn: (id: string, expanded: boolean) => void;
  renderCell: (cell: TaskBoardColumn) => ReactNode;
  preview: (cell: TaskBoardColumn) => TaskBoardMovePlan | undefined;
  panning: boolean;
  panHandlers: Omit<ReturnType<typeof useTaskBoardPan>, "panning">;
}

type BoardGridProps = Omit<SwimlanesProps, "lanes" | "collapsedColumns" | "renderCell"> & {
  lanes: readonly TaskBoardLane[] | undefined;
  openColumns: readonly TaskBoardColumn[];
  expandedClosed: readonly TaskBoardColumn[];
  collapsedClosed: readonly TaskBoardColumn[];
  renderColumn: (column: TaskBoardColumn, collapsible: boolean, inLane?: boolean) => ReactNode;
};

function isNoLabel(column: TaskBoardColumn) {
  return column.group.dimension.startsWith("label") && column.group.value === null;
}

export function toggleCollapsedLane(current: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(current);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

export function TaskBoardGrid({
  lanes,
  openColumns,
  expandedClosed,
  collapsedClosed,
  renderColumn,
  ...props
}: BoardGridProps) {
  if (lanes)
    return (
      <TaskBoardSwimlanes
        {...props}
        lanes={lanes}
        collapsedColumns={new Set(collapsedClosed.map(({ id }) => id))}
        renderCell={(cell) => renderColumn(cell, false, true)}
      />
    );
  return (
    <>
      <div
        data-slot="task-kanban-scroll"
        className={cn(
          "flex min-w-0 flex-1 gap-2 overflow-x-auto",
          props.panning && "cursor-grabbing select-none",
        )}
        {...props.panHandlers}
      >
        {openColumns
          .filter((column) => !isNoLabel(column))
          .map((column) => renderColumn(column, false))}
      </div>
      {openColumns.filter(isNoLabel).map((column) => renderColumn(column, false))}
      <BoardClosedColumns
        expanded={expandedClosed}
        collapsed={collapsedClosed}
        statuses={props.statuses}
        activeId={props.activeId}
        onExpand={(id) => props.onToggleColumn(id, true)}
        renderColumn={renderColumn}
        preview={props.preview}
      />
    </>
  );
}

export function TaskBoardSwimlanes({
  lanes,
  columns,
  collapsedColumns,
  collapsedLanes,
  keyboardTarget,
  activeId,
  statuses,
  memberNameById,
  onToggleLane,
  onToggleColumn,
  renderCell,
  preview,
  panning,
  panHandlers,
}: SwimlanesProps) {
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!keyboardTarget) return;
    const cell = Array.from(
      scroll.current?.querySelectorAll<HTMLElement>("[data-board-cell]") ?? [],
    ).find((element) => element.dataset.boardCell === keyboardTarget);
    cell?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [keyboardTarget]);

  return (
    <div
      ref={scroll}
      data-slot="task-kanban-scroll"
      className={cn(
        "min-h-0 min-w-0 flex-1 overflow-auto",
        panning && "cursor-grabbing select-none",
      )}
      {...panHandlers}
    >
      <div className="flex w-max min-w-full flex-col gap-2">
        <div
          data-slot="swimlane-column-headers"
          className="sticky top-0 z-20 flex gap-2 bg-surface-card pb-1"
        >
          {columns.map((column) =>
            collapsedColumns.has(column.id) ? (
              <button
                key={column.id}
                type="button"
                aria-expanded="false"
                aria-label={`${column.name}, show column`}
                onClick={() => onToggleColumn(column.id, true)}
                className="flex w-[2.4rem] shrink-0 cursor-pointer items-center justify-center rounded-card border-0 bg-fill-faint text-fg-muted hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
              >
                <ChevronRight aria-hidden="true" className="size-4" />
                <span className="sr-only">{column.name}</span>
              </button>
            ) : (
              <div
                key={column.id}
                className={cn(
                  "w-[13.333333rem] flex-none",
                  column.group.dimension.startsWith("label") && "w-59",
                )}
              >
                <BoardColumnHeader
                  column={column}
                  statuses={statuses}
                  memberNameById={memberNameById}
                  onCollapse={isClosed(column) ? () => onToggleColumn(column.id, false) : undefined}
                />
              </div>
            ),
          )}
        </div>
        {lanes.map(({ header, cells }) => {
          const collapsed =
            collapsedLanes.has(header.id) && !cells.some(({ id }) => id === keyboardTarget);
          const byColumnId = new Map(cells.map((cell) => [cell.baseColumnId, cell]));
          return (
            <section key={header.id} aria-label={header.name} className="flex flex-col gap-1">
              <h2 className="sticky left-0 m-0 w-fit max-w-full">
                <button
                  type="button"
                  aria-expanded={!collapsed}
                  onClick={() => onToggleLane(header.id)}
                  className="flex h-8 cursor-pointer items-center gap-2 rounded-inner border-0 bg-transparent px-2 text-body font-semibold text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
                >
                  {collapsed ? (
                    <ChevronRight aria-hidden="true" className="size-4" />
                  ) : (
                    <ChevronDown aria-hidden="true" className="size-4" />
                  )}
                  <BoardColumnHeading
                    column={header}
                    statuses={statuses}
                    memberNameById={memberNameById}
                  />
                  <span className="font-normal text-fg-subtle tabular-nums">
                    {header.tasks.length}
                  </span>
                </button>
              </h2>
              {!collapsed && (
                <div className="flex items-stretch gap-2">
                  {columns.map((column) => {
                    const cell = byColumnId.get(column.id);
                    if (!cell) return null;
                    if (!collapsedColumns.has(column.id)) return renderCell(cell);
                    return (
                      <CollapsedDropColumn
                        key={cell.id}
                        id={cell.id}
                        data-board-cell={cell.id}
                        active={activeId === cell.id}
                        result={preview(cell)}
                        aria-label={`${header.name}, ${column.name}, show column`}
                        onClick={() => onToggleColumn(column.id, true)}
                        className="flex w-[2.4rem] shrink-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-card border-0 bg-fill-faint py-2 text-label text-fg-muted outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
                      >
                        <span className="font-medium [writing-mode:vertical-rl]">
                          {column.name}
                        </span>
                        <span className="tabular-nums">{cell.tasks.length}</span>
                      </CollapsedDropColumn>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
