import {
  resolveTaskStatus,
  type SubTaskProgress,
  type ManualOrderEdge,
  type TaskPriority,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceProject } from "@sigo/workspaces/contract";
import { useRef, type RefObject } from "react";

import {
  DragSurface,
  useDragLayoutTransition,
  type DragLocation,
} from "../../ui/drag-and-drop.tsx";
import { TaskMoveMenuItems } from "./task-board-card-move-menu.tsx";
import { TaskKeyboardFeedback } from "./task-keyboard-feedback.tsx";
import {
  ListCompletedFooter,
  ListDragFeedback,
  ListDragOverlay,
  ListDragRow,
  ListDropCanvas,
  ListGroupDragNote,
} from "./task-list-drag-feedback.tsx";
import { listDragDestination, listDragGap } from "./task-list-drag-layout.ts";
import { TaskListGroupHeader } from "./task-list-group-header.tsx";
import { taskOccurrence, virtualItemKey, type VirtualListItem } from "./task-list-items.ts";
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
  const movingIds = new Set(moves.dragged.map(({ task }) => task.id));
  const movingColumns = new Set(moves.dragged.map(({ column }) => column.id));
  const ordering = move?.ordering ?? "priority";
  const active =
    moves.dragId && moves.placement ? moves.plan(moves.dragId, moves.placement) : undefined;
  const gap =
    moves.placement && active?.allowed && active.positions.length && ordering === "manual"
      ? listDragGap(moves.rows, moves.placement, 36 * moves.dragged.length)
      : null;
  const pointer = useRef<DragLocation | null>(null);
  useDragLayoutTransition(scrollRef, moves.dragId !== null, "data-list-drag-row");

  function destination(location: DragLocation) {
    const root = scrollRef.current;
    const canvas = root?.querySelector("[data-task-list-canvas]");
    if (!root || !canvas) return null;
    const bounds = root.getBoundingClientRect();
    if (
      location.x < bounds.left ||
      location.x >= bounds.right ||
      location.y < bounds.top ||
      location.y >= bounds.bottom
    )
      return null;
    return listDragDestination(
      moves.rows,
      location.y - canvas.getBoundingClientRect().top,
      movingIds,
      ordering,
      gap,
    );
  }

  function updatePlacement(location: DragLocation) {
    const next = destination(location);
    moves.setPlacement((current) =>
      current?.columnId === next?.columnId && current?.beforeTaskId === next?.beforeTaskId
        ? current
        : next,
    );
  }

  function renderTask(item: Extract<VirtualListItem, { kind: "task" }>, preview = false) {
    const occurrenceId = taskOccurrence(item);
    const source = occurrenceId && moves.sources.get(occurrenceId);
    const keyboardSource = !!(
      source &&
      occurrenceId &&
      shared.canMutate &&
      item.kind === "task" &&
      item.depth === 0
    );

    return (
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
                toggle: (range) => selection.toggleRow(item.task.id, range, taskOccurrence(item)),
              }
            : undefined
        }
        activePicker={activePicker?.taskId === taskOccurrence(item) ? activePicker.kind : null}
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
        moveFocusId={preview ? undefined : occurrenceId}
        movePreview={preview}
        moveGhost={!preview && movingIds.has(item.task.id)}
        onMoveKeyDown={
          !preview && keyboardSource && source && occurrenceId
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
          moves.keyboard.lifted?.occurrenceId === occurrenceId ? moves.keyboard.cancel : undefined
        }
        moveMenu={
          !preview && source && occurrenceId && move && shared.canMutate ? (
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
    );
  }

  const sourceIndex = flatItems.findIndex(
    (item) => item.kind === "task" && taskOccurrence(item) === moves.dragId,
  );
  const renderIndices = new Set(virtualRows.map(({ index }) => index));
  if (sourceIndex >= 0) renderIndices.add(sourceIndex);
  // A large selection may open a gap taller than the virtualizer's overscan.
  if (gap) {
    const first = virtualRows[0]?.index ?? 0;
    const extra = Math.ceil(gap.size / 36);
    for (let index = Math.max(0, first - extra); index < first; index++) renderIndices.add(index);
  }
  const targetRows = moves.rows.filter((row) => row.columnId === moves.placement?.columnId);
  const firstTarget = targetRows[0];
  const lastTarget = targetRows.at(-1);
  const preview = (id: string) => {
    const item = flatItems.find((item) => item.kind === "task" && taskOccurrence(item) === id);
    return (
      item?.kind === "task" && (
        <ListDragOverlay count={movingIds.size}>{renderTask(item, true)}</ListDragOverlay>
      )
    );
  };

  return (
    <DragSurface
      onStart={(id) => {
        moves.lift(id);
      }}
      onMove={(location) => {
        pointer.current = location;
        updatePlacement(location);
      }}
      onEnd={(location) => {
        const target = location && destination(location);
        const result =
          location && target && moves.dragId === location.sourceId
            ? moves.plan(location.sourceId, target)
            : undefined;
        pointer.current = null;
        moves.finish(
          result?.allowed ? result.positions : [],
          moves.dragged[0]?.task.id ?? "",
          target?.columnId ?? "",
          false,
        );
      }}
      overlay={preview}
    >
      <section
        ref={scrollRef}
        aria-label="Task groups"
        data-task-board-dragging={moves.dragId ? "true" : undefined}
        onScroll={() => {
          if (pointer.current) updatePlacement(pointer.current);
        }}
        className="min-h-0 flex-1 overflow-y-auto px-3 pt-0.5 pb-6"
      >
        <ListDropCanvas height={totalCanvasHeight + (gap?.size ?? 0)}>
          <ListDragFeedback
            first={firstTarget}
            last={lastTarget}
            gap={gap}
            allowed={active?.allowed === true}
          />
          {[...renderIndices]
            .sort((a, b) => a - b)
            .map((index) => {
              const item = flatItems[index];
              const row = moves.rows[index];
              if (!item || !row) return null;
              const occurrence = item.kind === "task" ? taskOccurrence(item) : undefined;
              const id = occurrence ?? virtualItemKey(item, index);
              const sortedSource =
                ordering !== "manual" && row.columnId && movingColumns.has(row.columnId);
              const result =
                moves.dragId && row.columnId
                  ? moves.plan(moves.dragId, { columnId: row.columnId })
                  : undefined;
              const target = moves.placement?.columnId === row.columnId;
              return (
                <ListDragRow
                  key={id}
                  id={id}
                  index={index}
                  enabled={
                    !!(
                      move &&
                      shared.canMutate &&
                      occurrence &&
                      moves.sources.has(occurrence) &&
                      item.kind === "task" &&
                      item.depth === 0
                    )
                  }
                  top={row.start + (gap && index >= gap.index ? gap.size : 0)}
                  dimmed={!!(result && !result.allowed && !sortedSource)}
                >
                  {item.kind === "task" ? (
                    renderTask(item)
                  ) : (
                    <>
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
                      {moves.dragId && (
                        <ListGroupDragNote
                          target={target}
                          result={target ? active : result}
                          sortedSource={!!sortedSource}
                          ordering={ordering}
                          onSwitchToManual={move?.onSwitchToManual}
                        />
                      )}
                    </>
                  )}
                </ListDragRow>
              );
            })}
        </ListDropCanvas>
        {completedFooter && <ListCompletedFooter {...completedFooter} />}
        <TaskKeyboardFeedback
          {...{ name: moves.keyboard.lifted?.name, announcement: moves.keyboard.announcement }}
        />
      </section>
    </DragSurface>
  );
}
