import {
  resolveTaskStatus,
  type SubTaskProgress,
  type ManualOrderEdge,
  type TaskPriority,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceProject } from "@sigo/workspaces/contract";
import type { RefObject } from "react";

import { TaskListGroupHeader } from "./task-list-group-header.tsx";
import { taskOccurrence, type VirtualListItem } from "./task-list-items.ts";
import { TaskListRow, type ActiveRowPickerKind, type TaskListRowProps } from "./task-list-row.tsx";
import type { useTaskListSelection } from "./use-task-list-selection.ts";

type ActivePicker = { readonly taskId: string; readonly kind: ActiveRowPickerKind };

interface TaskListVirtualRowsProps {
  readonly canvas: {
    readonly scrollRef: RefObject<HTMLDivElement | null>;
    readonly totalCanvasHeight: number;
    readonly virtualRows: readonly {
      readonly key: string | number | bigint;
      readonly index: number;
      readonly start: number;
    }[];
    readonly flatItems: readonly VirtualListItem[];
  };
  readonly display: {
    readonly tasksById: ReadonlyMap<string, TaskRow>;
    readonly projectsById: ReadonlyMap<string, WorkspaceProject>;
    readonly progressByParent: ReadonlyMap<string, SubTaskProgress>;
    readonly statusById: ReadonlyMap<string, TaskStatusRow>;
    readonly isProjectList: boolean;
    readonly activeTaskId: string | null;
    readonly activePicker: ActivePicker | null;
  };
  readonly actions: {
    readonly toggleClosedGroup: (statusId: string) => void;
    readonly toggleTask: (id: string) => void;
    readonly setSelectedTaskId: (id: string) => void;
    readonly setActivePicker: (picker: ActivePicker | null) => void;
    readonly onOpenTask: (task: TaskRow) => void;
    readonly deleteTask: (task: TaskRow) => void;
    readonly moveToEdge?:
      | ((id: string, edge: ManualOrderEdge, occurrence?: string) => void)
      | undefined;
    readonly handleChangeStatus: (task: TaskRow, statusId: string) => void;
    readonly handleChangePriority: (task: TaskRow, priority: TaskPriority) => void;
    readonly handleChangeOwner: (task: TaskRow, ownerId: string | null) => void;
    readonly handleChangeDueDate: (task: TaskRow, dueDate: string | null) => void;
  };
  readonly completedFooter?:
    | { readonly count: number; readonly shown: boolean; readonly toggle: () => void }
    | undefined;
  readonly selection: ReturnType<typeof useTaskListSelection>;
  readonly shared: Pick<
    TaskListRowProps,
    | "workspaceKey"
    | "statuses"
    | "members"
    | "onOpenProject"
    | "memberNameById"
    | "canMutate"
    | "labels"
    | "now"
  >;
}

export function TaskListVirtualRows({
  canvas: { scrollRef, totalCanvasHeight, virtualRows, flatItems },
  display: {
    tasksById,
    projectsById,
    progressByParent,
    statusById,
    isProjectList,
    activeTaskId,
    activePicker,
  },
  actions: {
    toggleClosedGroup,
    toggleTask,
    setSelectedTaskId,
    setActivePicker,
    onOpenTask,
    deleteTask,
    moveToEdge,
    handleChangeStatus,
    handleChangePriority,
    handleChangeOwner,
    handleChangeDueDate,
  },
  selection,
  shared,
  completedFooter,
}: TaskListVirtualRowsProps) {
  const hasSelection = selection.selected.length > 0;
  return (
    <section
      ref={scrollRef}
      aria-label="Task groups"
      className="min-h-0 flex-1 overflow-y-auto px-3 pt-0.5 pb-6"
    >
      <div className="relative w-full" style={{ height: totalCanvasHeight }}>
        {virtualRows.map((virtualRow) => {
          const item = flatItems[virtualRow.index];
          if (!item) return null;

          return (
            <div
              key={virtualRow.key}
              data-index={virtualRow.index}
              className="absolute left-0 w-full"
              style={{ top: virtualRow.start }}
            >
              {item.kind !== "task" ? (
                <TaskListGroupHeader
                  item={item}
                  statuses={shared.statuses}
                  onToggleClosed={toggleClosedGroup}
                  selection={
                    selection.enabled
                      ? selection.groupToggle(
                          item.kind === "project-header" ||
                            item.kind === "label-header" ||
                            item.kind === "property-header"
                            ? item.taskIds
                            : item.group.tasks.map(({ id }) => id),
                        )
                      : undefined
                  }
                />
              ) : (
                <TaskListRow
                  task={item.task}
                  hierarchy={{
                    depth: item.depth,
                    parent:
                      item.depth === 0 && item.task.parentTaskId !== null
                        ? tasksById.get(item.task.parentTaskId)
                        : undefined,
                    expanded: item.expanded,
                    onToggle: () => {
                      setSelectedTaskId(taskOccurrence(item));
                      toggleTask(item.task.id);
                    },
                    progress: progressByParent.get(item.task.id),
                  }}
                  {...shared}
                  status={resolveTaskStatus(item.task.statusId, statusById)}
                  project={
                    isProjectList || item.task.projectId === null
                      ? undefined
                      : projectsById.get(item.task.projectId)
                  }
                  selected={activeTaskId === taskOccurrence(item)}
                  excludedLabelId={item.section?.label?.id}
                  selection={
                    selection.enabled
                      ? {
                          checked: selection.ids.has(item.task.id),
                          visible: hasSelection,
                          toggle: (range) =>
                            selection.toggleRow(item.task.id, range, taskOccurrence(item)),
                        }
                      : undefined
                  }
                  activePicker={
                    activePicker?.taskId === taskOccurrence(item) ? activePicker.kind : null
                  }
                  onActivePickerChange={(kind) =>
                    setActivePicker(kind ? { taskId: taskOccurrence(item), kind } : null)
                  }
                  onSelectRow={() => setSelectedTaskId(taskOccurrence(item))}
                  onOpenTask={() => onOpenTask(item.task)}
                  onChangeStatus={(statusId) => handleChangeStatus(item.task, statusId)}
                  onChangePriority={(priority) => handleChangePriority(item.task, priority)}
                  onChangeOwner={(ownerId) => handleChangeOwner(item.task, ownerId)}
                  onChangeDueDate={(dueDate) => handleChangeDueDate(item.task, dueDate)}
                  onDeleteTask={() => deleteTask(item.task)}
                  onMoveToEdge={
                    moveToEdge && item.depth === 0
                      ? (edge) => moveToEdge(item.task.id, edge, taskOccurrence(item))
                      : undefined
                  }
                />
              )}
            </div>
          );
        })}
      </div>
      {completedFooter && (
        <div className="flex items-center gap-2 py-1 pl-10 text-label text-fg-subtle">
          {!completedFooter.shown && (
            <span>
              {completedFooter.count} completed or canceled{" "}
              {completedFooter.count === 1 ? "Task is" : "Tasks are"} hidden
            </span>
          )}
          <button
            type="button"
            className="rounded-capsule border-0 bg-transparent px-2 py-1 font-medium text-fg hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
            onClick={completedFooter.toggle}
          >
            {completedFooter.shown ? "Hide completed" : "Show completed"}
          </button>
        </div>
      )}
    </section>
  );
}
