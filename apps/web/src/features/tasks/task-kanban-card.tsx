import {
  classifyTaskDueDate,
  shouldShowDueDateInRow,
  type SubTaskProgress,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import { Calendar as CalendarIcon } from "lucide-react";
import type { DragEventHandler } from "react";

import { cn } from "../../ui/index.ts";
import { SubTaskProgressChip } from "./sub-task-progress-chip.tsx";
import {
  formatShortDueDate,
  TaskOwnerAvatar,
  TaskPriorityIcon,
  TaskStatusGlyph,
} from "./task-glyphs.tsx";
import { TaskParentTitle } from "./task-parent-title.tsx";
import { TaskStatusPicker } from "./task-pickers.tsx";

export function TaskKanbanCard({
  task,
  status,
  statuses,
  parent,
  progress,
  ownerName,
  canMutate,
  now,
  onOpen,
  onChangeStatus,
  onDragStart,
  onDragEnd,
}: {
  readonly task: TaskRow;
  readonly status: TaskStatusRow;
  readonly statuses: readonly TaskStatusRow[];
  readonly parent: TaskRow | undefined;
  readonly progress: SubTaskProgress | undefined;
  readonly ownerName: string | null;
  readonly canMutate: boolean;
  readonly now: number;
  readonly onOpen: () => void;
  readonly onChangeStatus: (id: string) => void;
  readonly onDragStart: DragEventHandler<HTMLElement>;
  readonly onDragEnd: DragEventHandler<HTMLElement>;
}) {
  const due =
    task.dueDate && shouldShowDueDateInRow(task.dueDate, now)
      ? formatShortDueDate(task.dueDate)
      : null;
  return (
    <article
      draggable={canMutate}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      className="ring-hairline relative flex flex-col gap-1.5 rounded-inner bg-surface-card p-2.5 text-fg ring-line-hair"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <TaskPriorityIcon priority={task.priority} size="sm" />
        <span className="flex-1 truncate text-label text-fg-subtle tabular-nums">
          {task.identifier}
        </span>
        {canMutate && (
          <TaskStatusPicker
            value={task.statusId}
            statuses={statuses}
            onChange={onChangeStatus}
            trigger={
              <button
                type="button"
                aria-label={`Status: ${status.name}`}
                className="relative z-10 grid size-5 flex-none cursor-pointer place-items-center rounded-inner border-0 bg-transparent p-0 outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus"
              >
                <TaskStatusGlyph status={status} size="sm" />
              </button>
            }
          />
        )}
        <TaskOwnerAvatar name={ownerName} size="sm" />
      </div>
      {parent && <TaskParentTitle parent={parent} className="max-w-full text-label" />}
      <a
        href={`#${encodeURIComponent(task.identifier ?? task.id)}`}
        aria-label={task.identifier ? `${task.identifier} ${task.title}` : task.title}
        onClick={(event) => {
          event.preventDefault();
          onOpen();
        }}
        className="line-clamp-2 text-body font-medium text-fg no-underline outline-none before:absolute before:inset-0 before:rounded-inner before:content-[''] focus-visible:before:ring-2 focus-visible:before:ring-line-focus"
      >
        {task.title}
      </a>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 empty:hidden">
        <SubTaskProgressChip
          progress={progress}
          appearance="plain"
          readOnly={!canMutate}
          className="relative z-10"
        />
        {due && (
          <span
            title="Due date"
            className={cn(
              "inline-flex items-center gap-1 text-label",
              classifyTaskDueDate(task.dueDate, now) === "overdue"
                ? "text-status-attention"
                : "text-fg-muted",
            )}
          >
            <CalendarIcon aria-hidden="true" className="size-3" />
            {due}
          </span>
        )}
      </div>
    </article>
  );
}
