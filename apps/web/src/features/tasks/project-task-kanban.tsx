import {
  DEFAULT_TASK_STATUSES,
  TASK_STATUS_CATEGORIES,
  isStatusCategoryClosed,
  resolveTaskStatus,
  type SubTaskProgress,
  type TaskCategoryGroup,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import { type DragEvent, useRef, useState } from "react";

import { TaskStatusGlyph } from "./task-glyphs.tsx";
import { TaskKanbanCard } from "./task-kanban-card.tsx";
import type { WorkspaceTaskLabels } from "./task-label-controls.tsx";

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
  const ordered = TASK_STATUS_CATEGORIES.flatMap((category) =>
    allStatuses
      .filter((status) => status.category === category)
      .sort((a, b) => a.position - b.position),
  );
  const closed = ordered.filter(
    (status) =>
      isStatusCategoryClosed(status.category) && (!hasFilters || tasksByStatus.has(status.id)),
  );
  const isExpanded = (id: string) => overrides.get(id) ?? onlyClosed;
  const expanded = [
    ...ordered.filter((status) => !isStatusCategoryClosed(status.category)),
    ...closed.filter((status) => isExpanded(status.id)),
  ];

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

  return (
    <section
      aria-label="Task Kanban"
      className="flex min-h-0 flex-1 gap-2 overflow-hidden px-3 pb-3"
    >
      <div className="flex min-w-0 flex-1 gap-2 overflow-x-auto">
        {expanded.map((status) => {
          const tasks = tasksByStatus.get(status.id) ?? [];
          return (
            <section
              key={status.id}
              aria-label={status.name}
              onDragOver={allowDrop}
              onDrop={(event) => drop(event, status.id)}
              className="flex min-h-0 min-w-30 flex-1 basis-0 flex-col rounded-card bg-fill-faint"
            >
              <h2 className="m-0 flex h-9 flex-none items-center gap-2 px-2 text-body font-semibold text-fg">
                <TaskStatusGlyph status={status} statuses={allStatuses} />
                <span className="truncate" title={status.name}>
                  {status.name}
                </span>
                <span className="font-normal text-fg-subtle tabular-nums">
                  {String(tasks.length)}
                </span>
              </h2>
              <div className="flex min-h-0 flex-col gap-1.5 overflow-y-auto px-1.5 pt-1 pb-2">
                {tasks.map((task) => (
                  <TaskKanbanCard
                    key={task.id}
                    task={task}
                    status={status}
                    statuses={allStatuses}
                    parent={
                      task.parentTaskId === null ? undefined : tasksById.get(task.parentTaskId)
                    }
                    progress={progressByParent.get(task.id)}
                    canMutate={canMutate}
                    labels={labels}
                    now={now}
                    ownerName={
                      task.ownerId ? (memberNameById.get(task.ownerId) ?? "Former member") : null
                    }
                    onOpen={() => onOpenTask(task)}
                    onChangeStatus={(id) => onChangeStatus(task, id)}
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
        })}
      </div>
      {closed.length > 0 && (
        <div
          role="group"
          aria-label="Closed columns"
          className="flex w-9 flex-none flex-col gap-2 overflow-y-auto"
        >
          {closed.map((status) => {
            const open = isExpanded(status.id);
            const count = tasksByStatus.get(status.id)?.length ?? 0;
            return (
              <button
                key={status.id}
                type="button"
                aria-expanded={open}

                onClick={() => setOverrides((current) => new Map(current).set(status.id, !open))}
                onDragOver={allowDrop}
                onDrop={(event) => drop(event, status.id)}
                className="flex shrink-0 cursor-pointer flex-col items-center gap-2 rounded-card border-0 bg-fill-faint py-3 text-label text-fg-muted outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset"
              >
                <TaskStatusGlyph status={status} statuses={allStatuses} />
                <span className="font-medium [writing-mode:vertical-rl]">{status.name}</span>
                <span className="tabular-nums">{String(count)}</span>
                <span className="sr-only">{count === 1 ? "Task" : "Tasks"}</span>
              </button>
            );
          })}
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
  readonly labels?: WorkspaceTaskLabels | undefined;
}
