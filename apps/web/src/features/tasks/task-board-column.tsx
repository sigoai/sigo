import {
  isStatusCategoryClosed,
  type TaskStatusRow,
  type TaskPriority,
} from "@sigo/tasks/contract";
import type { ComponentProps, CSSProperties, ReactNode } from "react";

import { useDragItem, useDropTarget } from "../../ui/drag-and-drop.tsx";
import { cn } from "../../ui/index.ts";
import type { TaskBoardColumn } from "./task-board-projection.ts";
import { TaskOwnerAvatar, TaskPriorityIcon, TaskStatusGlyph } from "./task-glyphs.tsx";
import { TaskKanbanCard } from "./task-kanban-card.tsx";
import { TaskLabelDot } from "./task-label-chip.tsx";
import { TaskProjectLabel } from "./task-project-picker.tsx";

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
      {group.dimension === "owner" && (
        <TaskOwnerAvatar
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
    <section ref={ref} aria-label={name} className={className}>
      {children}
    </section>
  );
}

export function CollapsedDropColumn({
  id,
  active,
  className,
  ...props
}: ComponentProps<"button"> & { id: string; active: boolean }) {
  const { ref } = useDropTarget(id);
  return (
    <button
      ref={ref}
      type="button"
      className={cn(className, active && "ring-1 ring-accent ring-inset")}
      {...props}
    />
  );
}

export function BoardClosedColumns({
  expanded,
  collapsed,
  statuses,
  activeId,
  onExpand,
  renderColumn,
}: {
  expanded: readonly TaskBoardColumn[];
  collapsed: readonly TaskBoardColumn[];
  statuses: readonly TaskStatusRow[];
  activeId: string | undefined;
  onExpand: (id: string) => void;
  renderColumn: (column: TaskBoardColumn, collapsible: boolean) => ReactNode;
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
        <div className="flex w-[2.4rem] flex-none flex-col gap-2 overflow-y-auto">
          {collapsed.map((column) => {
            const status = column.status!;
            const count = column.tasks.length;
            const taskWord = count === 1 ? "Task" : "Tasks";
            return (
              <CollapsedDropColumn
                key={status.id}
                id={status.id}
                active={activeId === status.id}
                aria-expanded="false"
                onClick={() => onExpand(status.id)}
                className="flex w-[2.4rem] shrink-0 cursor-pointer flex-col items-center gap-2 rounded-card border-0 bg-fill-faint py-3 text-label text-fg-muted outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset"
              >
                <TaskStatusGlyph status={status} statuses={statuses} />
                <span className="font-medium [writing-mode:vertical-rl]">{status.name}</span>
                <span className="tabular-nums">{String(count)}</span>
                <span className="sr-only">{taskWord}, show column</span>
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
