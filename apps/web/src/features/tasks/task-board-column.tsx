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
