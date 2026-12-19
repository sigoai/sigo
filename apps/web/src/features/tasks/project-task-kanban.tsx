import {
  DEFAULT_TASK_STATUSES,
  isStatusCategoryClosed,
  orderTaskStatusesForBoard,
  resolveTaskStatus,
  type SubTaskProgress,
  type TaskCategoryGroup,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import { ChevronLeft, Ellipsis } from "lucide-react";
import { type DragEvent, useRef, useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { TaskStatusGlyph } from "./task-glyphs.tsx";
import { TaskKanbanCard } from "./task-kanban-card.tsx";
import type { WorkspaceTaskLabels } from "./task-label-controls.tsx";
import type { MoveTaskToEdge } from "./task-manual-order.ts";

export function ProjectTaskKanban({
  groups,
  tasksById,
  progressByParent,
  statuses,
  memberNameById,
  canMutate,
  hasFilters = false,
  onlyClosed = false,
  now,
  onOpenTask,
  onChangeStatus,
  onMoveToEdge,
  labels,
}: ProjectTaskKanbanProps) {
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const draggedTask = useRef<TaskRow | null>(null);
  const allStatuses = statuses.length > 0 ? statuses : DEFAULT_TASK_STATUSES;
  const statusById = new Map(allStatuses.map((status) => [status.id, status]));
  const tasksByStatus = new Map<string, TaskRow[]>();
  for (const group of groups) {
    for (const task of group.tasks) {
      const statusId = resolveTaskStatus(task.statusId, statusById)?.id ?? task.statusId;
      const tasks = tasksByStatus.get(statusId);
      if (tasks) tasks.push(task);
      else tasksByStatus.set(statusId, [task]);
    }
  }
  // Kanban keeps settings order: Backlog through Canceled, one column per live status.
  const ordered = orderTaskStatusesForBoard(allStatuses);
  const closed = ordered.filter(
    (status) =>
      isStatusCategoryClosed(status.category) && (!hasFilters || tasksByStatus.has(status.id)),
  );
  const isExpanded = (id: string) => overrides.get(id) ?? onlyClosed;
  const openColumns = ordered.filter((status) => !isStatusCategoryClosed(status.category));
  const expandedClosed = closed.filter((status) => isExpanded(status.id));
  const collapsedClosed = closed.filter((status) => !isExpanded(status.id));

  function allowDrop(event: DragEvent) {
    if (!canMutate || draggedTask.current === null) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  }

  function drop(event: DragEvent, statusId: string) {
    if (!canMutate || draggedTask.current === null) return;
    event.preventDefault();
    const task = draggedTask.current;
    draggedTask.current = null;
    onChangeStatus(tasksById.get(task.id) ?? task, statusId);
  }

  function renderColumn(status: TaskStatusRow, collapsible: boolean) {
    const tasks = tasksByStatus.get(status.id) ?? [];
    const count = tasks.length;
    const taskWord = count === 1 ? "Task" : "Tasks";
    return (
      <section
        key={status.id}
        aria-label={status.name}
        onDragOver={allowDrop}
        onDrop={(event) => drop(event, status.id)}
        // 13.333333rem at the 15px app root equals the designed 200px card column without a raw px literal.
        className="flex min-h-0 w-[13.333333rem] flex-none flex-col rounded-card bg-fill-faint"
      >
        <h2 className="m-0 flex h-9 flex-none items-center gap-2 px-2 text-body font-semibold text-fg">
          <TaskStatusGlyph status={status} statuses={allStatuses} />
          <span className="truncate" title={status.name}>
            {status.name}
          </span>
          <span className="font-normal text-fg-subtle tabular-nums">{String(count)}</span>
          {collapsible && (
            <button
              type="button"
              aria-expanded="true"
              aria-label={`${status.name} ${String(count)} ${taskWord}, hide column`}
              onClick={() => setOverrides((current) => new Map(current).set(status.id, false))}
              className="ml-auto grid size-6 shrink-0 cursor-pointer place-items-center rounded-inner border-0 bg-transparent p-0 text-fg-subtle outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
            >
              <ChevronLeft aria-hidden="true" className="size-3.5" />
            </button>
          )}
        </h2>
        <div className="flex min-h-0 flex-col gap-1.5 overflow-y-auto px-1.5 pt-1 pb-2">
          {tasks.map((task) => (
            <TaskKanbanCard
              key={task.id}
              task={task}
              status={status}
              statuses={allStatuses}
              parent={task.parentTaskId === null ? undefined : tasksById.get(task.parentTaskId)}
              progress={progressByParent.get(task.id)}
              canMutate={canMutate}
              labels={labels}
              now={now}
              ownerName={
                task.ownerId ? (memberNameById.get(task.ownerId) ?? "Former member") : null
              }
              onOpen={() => onOpenTask(task)}
              onChangeStatus={(id) => onChangeStatus(task, id)}
              onMoveToEdge={onMoveToEdge ? (edge) => onMoveToEdge(tasks, task.id, edge) : undefined}
              moveMenu={
                onMoveToEdge && (
                  <DropdownMenu modal={false}>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        aria-label={`Move ${task.title}`}
                        className="relative z-10 grid size-5 flex-none cursor-pointer place-items-center rounded-inner border-0 bg-transparent p-0 text-fg-muted outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus"
                      >
                        <Ellipsis aria-hidden="true" className="size-4" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" aria-label="Move to">
                      <DropdownMenuItem onSelect={() => onMoveToEdge(tasks, task.id, "top")}>
                        Move to top
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => onMoveToEdge(tasks, task.id, "bottom")}>
                        Move to bottom
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )
              }
              onDragStart={(event) => {
                if (!canMutate) return;
                draggedTask.current = task;
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", task.identifier ?? task.title);
              }}
              onDragEnd={() => {
                draggedTask.current = null;
              }}
            />
          ))}
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label="Task Kanban"
      className="flex min-h-0 flex-1 gap-2 overflow-hidden px-3 pb-3"
    >
      <div data-slot="task-kanban-scroll" className="flex min-w-0 flex-1 gap-2 overflow-x-auto">
        {openColumns.map((status) => renderColumn(status, false))}
      </div>
      {closed.length > 0 && (
        <div
          role="group"
          aria-label="Closed columns"
          data-slot="task-kanban-closed-columns"
          className="flex min-h-0 flex-none items-stretch gap-2"
        >
          {expandedClosed.map((status) => renderColumn(status, true))}
          {collapsedClosed.length > 0 && (
            <div
              // 2.4rem at the 15px app root equals the designed 36px closed column.
              className="flex w-[2.4rem] flex-none flex-col gap-2 overflow-y-auto"
            >
              {collapsedClosed.map((status) => {
                const count = tasksByStatus.get(status.id)?.length ?? 0;
                const taskWord = count === 1 ? "Task" : "Tasks";
                return (
                  <button
                    key={status.id}
                    type="button"
                    aria-expanded="false"
                    onClick={() => setOverrides((current) => new Map(current).set(status.id, true))}
                    onDragOver={allowDrop}
                    onDrop={(event) => drop(event, status.id)}
                    className="flex w-[2.4rem] shrink-0 cursor-pointer flex-col items-center gap-2 rounded-card border-0 bg-fill-faint py-3 text-label text-fg-muted outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset"
                  >
                    <TaskStatusGlyph status={status} statuses={allStatuses} />
                    <span className="font-medium [writing-mode:vertical-rl]">{status.name}</span>
                    <span className="tabular-nums">{String(count)}</span>
                    <span className="sr-only">{taskWord}, show column</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export interface ProjectTaskKanbanProps {
  readonly groups: readonly TaskCategoryGroup[];
  readonly tasksById: ReadonlyMap<string, TaskRow>;
  readonly progressByParent: ReadonlyMap<string, SubTaskProgress>;
  readonly statuses: readonly TaskStatusRow[];
  readonly memberNameById: ReadonlyMap<string, string>;
  readonly canMutate: boolean;
  readonly hasFilters?: boolean;
  readonly onlyClosed?: boolean;
  readonly now: number;
  readonly onOpenTask: (task: TaskRow) => void;
  readonly onChangeStatus: (task: TaskRow, statusId: string) => void;
  readonly onMoveToEdge?: MoveTaskToEdge | undefined;
  readonly labels?: WorkspaceTaskLabels | undefined;
}
