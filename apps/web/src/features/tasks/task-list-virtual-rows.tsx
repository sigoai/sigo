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

import { cn } from "../../ui/index.ts";
import { TaskMoveMenuItems } from "./task-board-card-move-menu.tsx";
import { TaskKeyboardFeedback } from "./task-keyboard-feedback.tsx";
import { TaskListGroupHeader } from "./task-list-group-header.tsx";
import { taskOccurrence, type VirtualListItem } from "./task-list-items.ts";
import { TaskListRow, type ActiveRowPickerKind, type TaskListRowProps } from "./task-list-row.tsx";
import { useTaskListMoves, type TaskListMoveConfig } from "./use-task-list-moves.ts";
import type { useTaskListSelection } from "./use-task-list-selection.ts";

type ActivePicker = { readonly taskId: string; readonly kind: ActiveRowPickerKind };

interface TaskListVirtualRowsProps {
  readonly move?: TaskListMoveConfig;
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
  move,
}: TaskListVirtualRowsProps) {
  const hasSelection = selection.selected.length > 0;
  const moves = useTaskListMoves({
    config: move,
    flatItems,
    root: scrollRef,
    selection,
    canMutate: shared.canMutate,
    statuses: shared.statuses,
    members: shared.members,
    projects: projectsById,
    labels: shared.labels,
  });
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
          const occurrenceId = item.kind === "task" ? taskOccurrence(item) : undefined;
          const source = occurrenceId && moves.sources.get(occurrenceId);
          const keyboardSource = !!(
            source &&
            occurrenceId &&
            shared.canMutate &&
            item.kind === "task" &&
            item.depth === 0
          );

          return (
            <div
              key={virtualRow.key}
              data-index={virtualRow.index}
              className={cn(
                "absolute left-0 w-full",
                source &&
                  moves.placement?.columnId === source.column.id &&
                  moves.placement.beforeTaskId === source.task.id &&
                  "border-t-2 border-dashed border-accent",
              )}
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
                  moveFocusId={occurrenceId}
                  moveGhost={moves.dragged.some(({ task }) => task.id === item.task.id)}
                  onMoveKeyDown={
                    keyboardSource && source && occurrenceId
                      ? (event) =>
                          moves.keyboard.onKeyDown(event, {
                            occurrenceId,
                            taskId: item.task.id,
                            cellId: source.column.id,
                            name: item.task.identifier ?? item.task.title,
                          })
                      : undefined
                  }
                  onMoveBlur={
                    moves.keyboard.lifted?.occurrenceId === occurrenceId
                      ? moves.keyboard.cancel
                      : undefined
                  }
                  moveMenu={
                    source && occurrenceId && move && shared.canMutate ? (
                      <TaskMoveMenuItems
                        task={item.task}
                        column={source.column}
                        columns={moves.columns}
                        statuses={shared.statuses}
                        memberNameById={shared.memberNameById}
                        plan={(target) => moves.plan(occurrenceId, { columnId: target.id })}
                        onMove={move.onBoardMove}
                        onMoveToEdge={
                          moveToEdge && item.depth === 0
                            ? (_group, id, edge) => moveToEdge(id, edge, occurrenceId)
                            : undefined
                        }
                      />
                    ) : undefined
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
      <TaskKeyboardFeedback
        name={moves.keyboard.lifted?.name}
        announcement={moves.keyboard.announcement}
      />
    </section>
  );
}
