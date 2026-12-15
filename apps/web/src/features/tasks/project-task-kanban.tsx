import {
  DEFAULT_TASK_STATUSES,
  TASK_STATUS_CATEGORIES,
  type SubTaskProgress,
  type TaskCategoryGroup,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import { useRef, useState } from "react";

import { SubTaskProgressChip } from "./sub-task-progress-chip.tsx";
import { TaskStatusGlyph } from "./task-glyphs.tsx";
import { TaskParentTitle } from "./task-parent-title.tsx";
import { TaskStatusPicker } from "./task-pickers.tsx";

export function ProjectTaskKanban({
  groups,
  tasksById,
  progressByParent,
  statuses,
  canMutate,
  onOpenTask,
  onChangeStatus,
}: {
  readonly groups: readonly TaskCategoryGroup[];
  readonly tasksById: ReadonlyMap<string, TaskRow>;
  readonly progressByParent: ReadonlyMap<string, SubTaskProgress>;
  readonly statuses: readonly TaskStatusRow[];
  readonly canMutate: boolean;
  readonly onOpenTask: (task: TaskRow) => void;
  readonly onChangeStatus: (task: TaskRow, statusId: string) => void;
}) {
  const [showClosed, setShowClosed] = useState(false);
  const draggedTask = useRef<TaskRow | null>(null);
  const tasksByStatus = new Map<string, TaskRow[]>();
  for (const group of groups) {
    for (const task of group.tasks) {
      const tasks = tasksByStatus.get(task.statusId);
      if (tasks) tasks.push(task);
      else tasksByStatus.set(task.statusId, [task]);
    }
  }
  const allStatuses = statuses.length > 0 ? statuses : DEFAULT_TASK_STATUSES;
  const ordered = TASK_STATUS_CATEGORIES.flatMap((category) =>
    allStatuses
      .filter((status) => status.category === category)
      .sort((a, b) => a.position - b.position),
  );

  return (
    <section
      aria-label="Task Kanban"
      className="flex min-h-0 flex-1 gap-2 overflow-x-auto px-3 pt-1 pb-3"
    >
      {ordered.map((status) => {
        if (!showClosed && (status.category === "completed" || status.category === "canceled")) {
          return null;
        }
        const tasks = tasksByStatus.get(status.id) ?? [];
        return (
          <section
            key={status.id}
            aria-label={status.name}
            onDragOver={(event) => {
              if (canMutate && draggedTask.current !== null) {
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
              }
            }}
            onDrop={(event) => {
              if (!canMutate || draggedTask.current === null) return;
              event.preventDefault();
              const task = draggedTask.current;
              draggedTask.current = null;
              onChangeStatus(tasksById.get(task.id) ?? task, status.id);
            }}
            className="flex min-h-0 w-47 flex-none flex-col rounded-card bg-fill-faint"
          >
            <h2 className="m-0 flex flex-none items-center gap-2 px-3 py-2 text-body font-semibold text-fg">
              <TaskStatusGlyph status={status} />
              {status.name}
              <span className="font-normal text-fg-subtle tabular-nums">
                {String(tasks.length)}
              </span>
            </h2>
            <div className="flex min-h-0 flex-col gap-2 overflow-y-auto px-2 pb-2">
              {tasks.map((task) => {
                const parent =
                  task.parentTaskId !== null ? tasksById.get(task.parentTaskId) : undefined;
                return (
                  <article
                    key={task.id}
                    draggable={canMutate}
                    onDragStart={(event) => {
                      if (!canMutate) return;
                      draggedTask.current = task;
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData("text/plain", task.identifier ?? task.title);
                    }}
                    onDragEnd={() => {
                      draggedTask.current = null;
                    }}
                    className="ring-hairline grid grid-cols-[minmax(0,1fr)_auto] items-start gap-1.5 rounded-inner bg-surface-card p-2 text-fg ring-line-hair"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenTask(task)}
                      className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 rounded-inner border-0 bg-transparent p-1 text-left text-body text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
                    >
                      {task.identifier && (
                        <span className="text-label text-fg-subtle">{task.identifier}</span>
                      )}
                      {parent && (
                        <TaskParentTitle parent={parent} className="max-w-full text-label" />
                      )}
                      <span className="line-clamp-2 font-medium">{task.title}</span>
                    </button>
                    {canMutate && (
                      <TaskStatusPicker
                        value={task.statusId}
                        statuses={allStatuses}
                        onChange={(id) => onChangeStatus(task, id)}
                        trigger={
                          <button
                            type="button"
                            aria-label={`Status: ${status.name}`}
                            className="grid size-6 flex-none cursor-pointer place-items-center rounded-inner border-0 bg-transparent text-fg-muted outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus"
                          >
                            <TaskStatusGlyph status={status} />
                          </button>
                        }
                      />
                    )}
                    <div className="col-span-2 empty:hidden">
                      <SubTaskProgressChip progress={progressByParent.get(task.id)} largeTarget />
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        );
      })}
      <button
        type="button"
        aria-expanded={showClosed}
        onClick={() => setShowClosed(!showClosed)}
        className="h-8 flex-none cursor-pointer rounded-row border-0 bg-fill-regular px-3 text-label text-fg-muted hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        {showClosed ? "Hide closed columns" : "Hidden columns"}
      </button>
    </section>
  );
}
