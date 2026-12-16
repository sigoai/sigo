import type {
  SubTaskProgress,
  TaskPriority,
  TaskRow,
  TaskStatusCategory,
  TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceProject } from "@sigo/workspaces/contract";
import type { RefObject } from "react";

import { TaskListGroupHeader } from "./task-list-group-header.tsx";
import type { VirtualListItem } from "./task-list-items.ts";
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
    readonly toggleClosedGroup: (category: TaskStatusCategory) => void;
    readonly toggleTask: (id: string) => void;
    readonly setSelectedTaskId: (id: string) => void;
    readonly setActivePicker: (picker: ActivePicker | null) => void;
    readonly onOpenTask: (task: TaskRow) => void;
    readonly deleteTask: (task: TaskRow) => void;
    readonly handleChangeStatus: (task: TaskRow, statusId: string) => void;
    readonly handleChangePriority: (task: TaskRow, priority: TaskPriority) => void;
    readonly handleChangeOwner: (task: TaskRow, ownerId: string | null) => void;
    readonly handleChangeDueDate: (task: TaskRow, dueDate: string | null) => void;
  };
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
    handleChangeStatus,
    handleChangePriority,
    handleChangeOwner,
    handleChangeDueDate,
  },
  selection,
  shared,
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
                  onToggleClosed={toggleClosedGroup}
                  selection={
                    selection.enabled
                      ? selection.groupToggle(
                          item.kind === "project-header"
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
                      setSelectedTaskId(item.task.id);
                      toggleTask(item.task.id);
                    },
                    progress: progressByParent.get(item.task.id),
                  }}
                  {...shared}
                  status={statusById.get(item.task.statusId)}
                  project={
                    isProjectList || item.task.projectId === null
                      ? undefined
                      : projectsById.get(item.task.projectId)
                  }
                  selected={activeTaskId === item.task.id}
                  selection={
                    selection.enabled
                      ? {
                          checked: selection.ids.has(item.task.id),
                          visible: hasSelection,
                          toggle: (range) => selection.toggleRow(item.task.id, range),
                        }
                      : undefined
                  }
                  activePicker={activePicker?.taskId === item.task.id ? activePicker.kind : null}
                  onActivePickerChange={(kind) =>
                    setActivePicker(kind ? { taskId: item.task.id, kind } : null)
                  }
                  onSelectRow={() => setSelectedTaskId(item.task.id)}
                  onOpenTask={() => onOpenTask(item.task)}
                  onChangeStatus={(statusId) => handleChangeStatus(item.task, statusId)}
                  onChangePriority={(priority) => handleChangePriority(item.task, priority)}
                  onChangeOwner={(ownerId) => handleChangeOwner(item.task, ownerId)}
                  onChangeDueDate={(dueDate) => handleChangeDueDate(item.task, dueDate)}
                  onDeleteTask={() => deleteTask(item.task)}
                />
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
