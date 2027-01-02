import {
  isStatusCategoryClosed,
  TASK_ORDERING_LABELS,
  type TaskOrdering,
  type TaskBoardMovePlan,
  type TaskStatusRow,
  type TaskPriority,
} from "@sigo/tasks/contract";
import { ChevronLeft } from "lucide-react";
import type { ComponentProps, CSSProperties, ReactNode } from "react";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useDragItem, useDropTarget } from "../../ui/drag-and-drop.tsx";
import { cn } from "../../ui/index.ts";
import type { TaskBoardColumn } from "./task-board-projection.ts";
import { TaskAssigneeAvatar, TaskPriorityIcon, TaskStatusGlyph } from "./task-glyphs.tsx";
import { TaskKanbanCard } from "./task-kanban-card.tsx";
import { TaskLabelDot } from "./task-label-chip.tsx";
import { GroupCount } from "./task-list-group-header.tsx";
import { TaskProjectLabel } from "./task-project-picker.tsx";

/**
 * Every open column has one width, whatever it groups by (design decision 0214).
 */
export const BOARD_COLUMN_WIDTH_CLASS = "w-80 flex-none";

/** The label that the column or its lane already names. */
export function columnLabelId({ label, lane }: TaskBoardColumn): string | undefined {
  return label?.id ?? (lane?.dimension.startsWith("label") ? (lane.value ?? undefined) : undefined);
}

export function boardColumnClass({ group }: TaskBoardColumn, inLane: boolean): string {
  return cn(
    "flex min-h-0 flex-col rounded-card bg-fill-faint",
    BOARD_COLUMN_WIDTH_CLASS,
    inLane && "max-h-96 min-h-14 pt-1.5",
    group.dimension.startsWith("label") &&
      group.value === null &&
      cn("border-s border-line-hair", !inLane && "max-w-[45%]"),
  );
}

export function isClosed(column: TaskBoardColumn) {
  return column.status && isStatusCategoryClosed(column.status.category);
}

export function BoardColumnHeading({
  column,
  statuses,
  memberNameById,
}: {
  column: TaskBoardColumn;
  statuses: readonly TaskStatusRow[];
  memberNameById: ReadonlyMap<string, string>;
}) {
  const { group, label, project, status, name } = column;
  if (project) return <TaskProjectLabel project={project} />;
  return (
    <>
      {status && <TaskStatusGlyph status={status} statuses={statuses} />}
      {label && <TaskLabelDot color={label.color} archived={label.archivedAt !== null} />}
      {group.dimension === "priority" && (
        <TaskPriorityIcon priority={(group.value ?? "none") as TaskPriority} size="sm" />
      )}
      {group.dimension === "assignee" && (
        <TaskAssigneeAvatar
          name={group.value ? (memberNameById.get(group.value) ?? name) : null}
          size="sm"
        />
      )}
      {group.value === null && group.dimension.startsWith("label") && (
        <span
          aria-hidden="true"
          className="size-2.5 rounded-capsule border border-dashed border-fg-subtle"
        />
      )}
      <span className="truncate" title={name}>
        {name}
      </span>
    </>
  );
}

export function BoardColumnHeader({
  column,
  statuses,
  memberNameById,
  onCollapse,
}: {
  column: TaskBoardColumn;
  statuses: readonly TaskStatusRow[];
  memberNameById: ReadonlyMap<string, string>;
  onCollapse?: (() => void) | undefined;
}) {
  const count = column.tasks.length;
  const taskWord = count === 1 ? "Task" : "Tasks";
  return (
    <h2 className="m-0 flex h-9 flex-none items-center gap-2 px-2 text-body font-semibold text-fg">
      <BoardColumnHeading column={column} statuses={statuses} memberNameById={memberNameById} />
      <GroupCount count={count} viewCount={column.viewCount} />
      {onCollapse && (
        <button
          type="button"
          aria-expanded="true"
          aria-label={`${column.name} ${String(count)} ${taskWord}, hide column`}
          onClick={onCollapse}
          className="ml-auto grid size-6 shrink-0 cursor-pointer place-items-center rounded-inner border-0 bg-transparent p-0 text-fg-subtle outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <ChevronLeft aria-hidden="true" className="size-3.5" />
        </button>
      )}
    </h2>
  );
}

export function BoardColumnMoveFeedback({
  result,
  sortedSource,
  active,
  ordering,
  onSwitchToManual,
  byLabel,
}: {
  result: TaskBoardMovePlan | undefined;
  sortedSource: boolean;
  active: boolean;
  ordering: TaskOrdering;
  onSwitchToManual: (() => void) | undefined;
  byLabel: boolean;
}) {
  return (
    <>
      {sortedSource && (
        <div className="mx-1.5 mb-1.5 flex flex-col items-center gap-1 text-label text-fg-muted">
          <span>{`Sorted by ${TASK_ORDERING_LABELS[ordering]}`}</span>
          <button
            type="button"
            className="cursor-pointer border-0 bg-transparent p-0 text-accent underline underline-offset-2"
            onClick={onSwitchToManual}
          >
            Switch to Manual
          </button>
        </div>
      )}
      {result && !result.allowed && !sortedSource && (
        <div className="px-2 py-1 text-center text-label text-fg-muted">{result.reason}</div>
      )}
      {active && result?.allowed && result.lines.length > 0 && (
        <div
          className={cn(
            "mx-1.5 rounded-inner bg-accent/10 px-2 py-2 text-center text-label text-fg",
            byLabel &&
              "mb-1.5 grid min-h-16 place-items-center border border-dashed border-accent bg-fill-selected font-medium",
          )}
          role="status"
        >
          {result.lines.map((line) => (
            <div key={line}>{line}</div>
          ))}
        </div>
      )}
    </>
  );
}

export function StatusDropColumn({
  id,
  name,
  className,
  children,
}: {
  id: string;
  name: string;
  className: string;
  children: ReactNode;
}) {
  const { ref } = useDropTarget(id);
  return (
    <section ref={ref} data-board-cell={id} aria-label={name} className={className}>
      {children}
    </section>
  );
}

export function CollapsedDropColumn({
  id,
  active,
  className,
  result,
  ...props
}: ComponentProps<"button"> & {
  id: string;
  active: boolean;
  result?: TaskBoardMovePlan | undefined;
}) {
  const { ref } = useDropTarget(id);
  const button = useRef<HTMLButtonElement | null>(null);
  const [bounds, setBounds] = useState<DOMRect | null>(null);
  const lines = result?.allowed ? result.lines : result ? [result.reason] : [];
  useLayoutEffect(() => {
    if (!active || !button.current) return;
    setBounds(button.current.getBoundingClientRect());
  }, [active]);
  return (
    <>
      <button
        ref={(element) => {
          button.current = element;
          ref(element);
        }}
        type="button"
        className={cn(
          className,
          active && result?.allowed && "ring-1 ring-accent ring-inset",
          result && !result.allowed && "opacity-50",
        )}
        aria-description={lines.join(". ") || undefined}
        title={lines.join(". ") || undefined}
        {...props}
      />
      {active &&
        bounds &&
        lines.length > 0 &&
        createPortal(
          <div
            role="status"
            className="pointer-events-none fixed z-40 max-w-64 -translate-x-full rounded-inner border border-line-hair bg-surface-popover px-3 py-2 text-label text-fg-on-popover shadow-overlay"
            style={{ left: bounds.left - 8, top: Math.max(8, bounds.top) }}
          >
            {lines.map((line) => (
              <div key={line}>{line}</div>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}

export function BoardClosedColumns({
  expanded,
  collapsed,
  statuses,
  activeId,
  onExpand,
  renderColumn,
  preview,
}: {
  expanded: readonly TaskBoardColumn[];
  collapsed: readonly TaskBoardColumn[];
  statuses: readonly TaskStatusRow[];
  activeId: string | undefined;
  onExpand: (id: string) => void;
  renderColumn: (column: TaskBoardColumn, collapsible: boolean) => ReactNode;
  preview: (column: TaskBoardColumn) => TaskBoardMovePlan | undefined;
}) {
  if (!expanded.length && !collapsed.length) return null;
  return (
    <div
      role="group"
      aria-label="Closed columns"
      data-slot="task-kanban-closed-columns"
      className="flex min-h-0 flex-none items-stretch gap-2"
    >
      {expanded.map((column) => renderColumn(column, true))}
      {collapsed.length > 0 && (
        <div className="flex w-9 flex-none flex-col gap-2 overflow-y-auto">
          {collapsed.map((column) => {
            const status = column.status!;
            const count = column.tasks.length;
            const taskWord = count === 1 ? "Task" : "Tasks";
            return (
              <CollapsedDropColumn
                key={status.id}
                id={status.id}
                active={activeId === status.id}
                result={preview(column)}
                aria-expanded="false"
                onClick={() => onExpand(status.id)}
                className="flex w-9 shrink-0 cursor-pointer flex-col items-center gap-2 rounded-card border-0 bg-fill-faint py-3 text-label text-fg-muted outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset"
              >
                <TaskStatusGlyph status={status} statuses={statuses} />
                <span className="font-medium [writing-mode:vertical-rl]">{status.name}</span>
                <span className="tabular-nums">{String(count)}</span>
                <span className="sr-only">
                  {taskWord}
                  {column.viewCount !== undefined && " found"}, show column
                </span>
              </CollapsedDropColumn>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function DraggableTaskKanbanCard(props: ComponentProps<typeof TaskKanbanCard>) {
  const { ref, isDragSource } = useDragItem(props.occurrenceId ?? props.task.id, !props.canMutate);
  return <TaskKanbanCard {...props} dragRef={ref} ghost={isDragSource || props.ghost === true} />;
}

export function BoardGap({ height }: { height: number }) {
  return (
    <div
      aria-hidden="true"
      data-active-board-gap
      className="h-(--drag-gap-height) shrink-0 rounded-inner border border-dashed border-accent transition-[height] duration-150 motion-reduce:transition-none starting:h-0"
      style={{ "--drag-gap-height": `${height}px` } as CSSProperties}
    />
  );
}
