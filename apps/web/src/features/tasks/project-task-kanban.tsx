import {
  DEFAULT_TASK_STATUSES,
  resolveTaskStatus,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import { useMemo, useRef, useState, type ComponentProps } from "react";

import { DragSurface, useDragLayoutTransition } from "../../ui/drag-and-drop.tsx";
import { cn } from "../../ui/index.ts";
import type { ProjectTaskKanbanProps } from "./project-task-kanban-props.ts";
import { BoardCardMoveMenu } from "./task-board-card-move-menu.tsx";
import { TaskBoardColumnCards } from "./task-board-column-cards.tsx";
import {
  BoardColumnHeader,
  BoardColumnMoveFeedback,
  BoardGap,
  BoardClosedColumns,
  DraggableTaskKanbanCard,
  StatusDropColumn,
  isClosed,
} from "./task-board-column.tsx";
import { TaskBoardDragOverlay } from "./task-board-drag-overlay.tsx";
import {
  projectTaskBoardColumns,
  taskBoardOccurrenceId,
  type TaskBoardColumn,
} from "./task-board-projection.ts";
import {
  boardCardSelection,
  boardTaskOccurrences,
  liftBoardSelection,
  planBoardOccurrenceMove,
  type BoardDragSelection,
  type BoardPlacement,
} from "./task-board-selection.ts";
import { TaskKanbanCard } from "./task-kanban-card.tsx";
import { TaskKeyboardFeedback, useTaskMoveFocus } from "./task-keyboard-feedback.tsx";
import { useTaskBoardKeyboard } from "./use-task-board-keyboard.ts";
import { useTaskBoardPan } from "./use-task-board-pan.ts";
import { useTaskBoardPointer } from "./use-task-board-pointer.ts";
export type { ProjectTaskKanbanProps } from "./project-task-kanban-props.ts";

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
  ordering = "priority",
  onSwitchToManual,
  onBoardMove,
  labels,
  columns,
  menuColumns,
  grouping = "status",
  members,
  projects,
  selection,
}: ProjectTaskKanbanProps) {
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [dragged, setDragged] = useState<BoardDragSelection | null>(null);
  const [placement, setPlacement] = useState<BoardPlacement | null>(null);
  const board = useRef<HTMLElement>(null);
  const { panning, ...panHandlers } = useTaskBoardPan();
  useDragLayoutTransition(board, dragged !== null, "data-task-board-card");
  const allStatuses = statuses.length > 0 ? statuses : DEFAULT_TASK_STATUSES;
  const statusById = useMemo(
    () => new Map(allStatuses.map((status) => [status.id, status])),
    [allStatuses],
  );
  const ordered = useMemo(
    () => columns ?? projectTaskBoardColumns({ groups, grouping, statuses: allStatuses, ordering }),
    [columns, groups, grouping, allStatuses, ordering],
  );
  const projected = useMemo(() => boardTaskOccurrences(ordered), [ordered]);
  const occurrences = useMemo(
    () => new Map(projected.map((occurrence) => [occurrence.id, occurrence])),
    [projected],
  );
  const columnsById = useMemo(
    () => new Map(ordered.map((column) => [column.id, column])),
    [ordered],
  );
  const closed = ordered.filter(
    (column) => isClosed(column) && (!hasFilters || column.tasks.length > 0),
  );
  const isExpanded = (id: string) => overrides.get(id) ?? onlyClosed;
  const openColumns = ordered.filter((column) => !isClosed(column));
  const expandedClosed = closed.filter((status) => isExpanded(status.id));
  const collapsedClosed = closed.filter((status) => !isExpanded(status.id));
  const visible = useMemo(
    () =>
      boardTaskOccurrences(
        ordered.filter(
          (column) =>
            !isClosed(column) ||
            ((overrides.get(column.id) ?? onlyClosed) && (!hasFilters || column.tasks.length > 0)),
        ),
      ),
    [ordered, overrides, onlyClosed, hasFilters],
  );
  const [focusTarget, setFocusTarget] = useState<{ columnId: string; taskId: string }>();
  const restoreFocus = useTaskMoveFocus(board);
  const keyboard = useTaskBoardKeyboard({
    cells: [...openColumns, ...expandedClosed, ...collapsedClosed].map(
      ({ id, name, tasks }, index) => ({
        id,
        name,
        tasks,
        columnIndex: index,
        laneIndex: 0,
      }),
    ),
    ordering,
    plan,
    onLift(id, element) {
      if (!canMutate || dragged) return undefined;
      const next = liftBoardSelection(
        id,
        projected,
        selection,
        ordering,
        board.current,
        element.closest("article")?.getBoundingClientRect(),
      );
      setDragged(next);
      return next?.taskIds;
    },
    onPlacement: setPlacement,
    onFinish(positions, taskId, columnId) {
      if (positions.length) {
        const column = columnsById.get(columnId);
        if (column) {
          setOverrides((current) => new Map(current).set(columnId, true));
          setFocusTarget({ columnId, taskId });
          restoreFocus(taskBoardOccurrenceId(taskId, column));
        }
        onBoardMove?.(positions);
      }
      setDragged(null);
      setPlacement(null);
    },
  });
  const pinnedTaskIds = useMemo(() => {
    const source = dragged && occurrences.get(dragged.id);
    return source ? new Set([source.task.id]) : undefined;
  }, [dragged, occurrences]);

  const pointer = useTaskBoardPointer({ ordering, dragged, placement, columnsById, setPlacement });

  function plan(occurrenceId: string, target: NonNullable<typeof placement>) {
    return planBoardOccurrenceMove({
      source: occurrences.get(occurrenceId),
      moving: dragged?.id === occurrenceId ? dragged.occurrences : undefined,
      destination:
        columnsById.get(target.columnId) ?? menuColumns?.find(({ id }) => id === target.columnId),
      tasksById,
      columnsById,
      target,
      statuses: allStatuses,
      ordering,
      canMutate,
      ...(members && { members }),
      ...(projects && { projects }),
      ...(labels && { labels: labels.byId, labelGroups: labels.groups }),
    });
  }

  function cardProps(
    task: TaskRow,
    status: TaskStatusRow,
    column: TaskBoardColumn,
  ): ComponentProps<typeof TaskKanbanCard> {
    return {
      task,
      status,
      statuses: allStatuses,
      parent: task.parentTaskId === null ? undefined : tasksById.get(task.parentTaskId),
      progress: progressByParent.get(task.id),
      canMutate,
      labels,
      occurrenceId: taskBoardOccurrenceId(task.id, column),
      hideOwner: column.group.dimension === "owner",
      excludedLabelId: column.label?.id,
      now,
      ownerName: task.ownerId ? (memberNameById.get(task.ownerId) ?? "Former member") : null,
      onOpen: () => onOpenTask(task),
      onChangeStatus: (id) => onChangeStatus(task, id),
    };
  }

  function renderColumn(column: TaskBoardColumn, collapsible: boolean) {
    const { id, name, tasks, status } = column;
    const result = dragged
      ? plan(dragged.id, placement?.columnId === id ? placement : { columnId: id })
      : undefined;
    const active = placement?.columnId === id;
    const sortedSource =
      dragged &&
      ordering !== "manual" &&
      dragged.occurrences.some(({ columnId }) => columnId === id);
    const showGap = active && result?.allowed && ordering === "manual" && !!result.positions.length;
    function renderLanding() {
      const task = dragged && occurrences.get(dragged.id)?.task;
      const status = task && resolveTaskStatus(task.statusId, statusById);
      if (keyboard.lifted && task && status)
        return (
          <TaskBoardDragOverlay count={dragged?.taskIds.size ?? 1}>
            <TaskKanbanCard {...cardProps(task, status, column)} preview />
          </TaskBoardDragOverlay>
        );
      return <BoardGap height={dragged?.height ?? 0} />;
    }
    return (
      <StatusDropColumn
        key={id}
        id={id}
        name={name}
        // 13.333333rem at the 15px app root equals the designed 200px card column without a raw px literal.
        className={cn(
          "flex min-h-0 w-[13.333333rem] flex-none flex-col rounded-card bg-fill-faint",
          column.group.dimension.startsWith("label") && "w-59 max-w-[45%]",
          column.group.dimension.startsWith("label") &&
            column.group.value === null &&
            "border-s border-line-hair",
          active && result?.allowed && "ring-1 ring-accent ring-inset",
          result && !result.allowed && (!sortedSource || active) && "opacity-50",
        )}
      >
        <BoardColumnHeader
          column={column}
          statuses={allStatuses}
          memberNameById={memberNameById}
          onCollapse={
            collapsible
              ? () => setOverrides((current) => new Map(current).set(id, false))
              : undefined
          }
        />
        <BoardColumnMoveFeedback
          result={result}
          sortedSource={!!sortedSource}
          active={active}
          ordering={ordering}
          onSwitchToManual={onSwitchToManual}
          byLabel={column.group.dimension.startsWith("label")}
          taskCount={dragged?.taskIds.size ?? 1}
        />
        <TaskBoardColumnCards
          tasks={tasks}
          gapBeforeTaskId={placement?.beforeTaskId}
          renderGap={showGap ? renderLanding : undefined}
          gapHeight={dragged?.height}
          pinnedTaskIds={pinnedTaskIds}
          revealTaskId={
            keyboard.lifted && active
              ? (placement.beforeTaskId ?? tasks.at(-1)?.id)
              : focusTarget?.columnId === id
                ? focusTarget.taskId
                : undefined
          }
          renderCard={(task) => {
            const occurrenceId = taskBoardOccurrenceId(task.id, column);
            const taskStatus = status ?? resolveTaskStatus(task.statusId, statusById);
            if (!taskStatus) return null;
            return (
              <DraggableTaskKanbanCard
                {...cardProps(task, taskStatus, column)}
                selection={boardCardSelection(
                  selection,
                  { id: occurrenceId, task, columnId: id },
                  visible,
                )}
                ghost={dragged?.taskIds.has(task.id) ?? false}
                onMoveKeyDown={
                  canMutate
                    ? (event) =>
                        keyboard.onKeyDown(event, {
                          occurrenceId,
                          taskId: task.id,
                          cellId: id,
                          name: task.identifier ?? task.title,
                        })
                    : undefined
                }
                onMoveBlur={
                  keyboard.lifted?.occurrenceId === occurrenceId ? keyboard.cancel : undefined
                }
                onMoveToEdge={
                  onMoveToEdge ? (edge) => onMoveToEdge(tasks, task.id, edge) : undefined
                }
                moveMenu={
                  canMutate && (
                    <BoardCardMoveMenu
                      task={task}
                      column={column}
                      columns={menuColumns ?? ordered}
                      statuses={allStatuses}
                      memberNameById={memberNameById}
                      plan={(target) => plan(occurrenceId, { columnId: target.id })}
                      onMove={onBoardMove}
                      onMoveToEdge={onMoveToEdge}
                    />
                  )
                }
              />
            );
          }}
        />
      </StatusDropColumn>
    );
  }

  return (
    <DragSurface
      onStart={(id, bounds) =>
        setDragged(liftBoardSelection(id, projected, selection, ordering, board.current, bounds))
      }
      onMove={pointer.onMove}
      onEnd={(location) => {
        const target = pointer.end(location);
        if (location && target) {
          const result = plan(location.sourceId, target);
          if (result.allowed && result.positions.length) onBoardMove?.(result.positions);
        }
        setDragged(null);
        setPlacement(null);
      }}
      overlay={(id) => {
        const occurrence = occurrences.get(id);
        const task = occurrence?.task;
        const status = task && resolveTaskStatus(task.statusId, statusById);
        const column = occurrence && columnsById.get(occurrence.columnId);
        return (
          task &&
          status &&
          column && (
            <TaskBoardDragOverlay count={dragged?.taskIds.size ?? 1}>
              <TaskKanbanCard {...cardProps(task, status, column)} />
            </TaskBoardDragOverlay>
          )
        );
      }}
    >
      <section
        ref={board}
        onFocusCapture={(event) => {
          if (
            focusTarget &&
            event.target.closest<HTMLElement>("[data-task-board-card]")?.dataset.taskId ===
              focusTarget.taskId
          )
            setFocusTarget(undefined);
        }}
        onScrollCapture={pointer.onScroll}
        data-task-board-dragging={dragged ? "true" : undefined}
        aria-label="Task Kanban"
        className="relative flex min-h-0 flex-1 gap-2 overflow-hidden px-3 pb-3"
      >
        <div
          data-slot="task-kanban-scroll"
          className={cn(
            "flex min-w-0 flex-1 gap-2 overflow-x-auto",
            panning && "cursor-grabbing select-none",
          )}
          {...panHandlers}
        >
          {openColumns
            .filter(
              (column) =>
                !(column.group.dimension.startsWith("label") && column.group.value === null),
            )
            .map((column) => renderColumn(column, false))}
        </div>
        {openColumns
          .filter(
            (column) => column.group.dimension.startsWith("label") && column.group.value === null,
          )
          .map((column) => renderColumn(column, false))}
        <BoardClosedColumns
          expanded={expandedClosed}
          collapsed={collapsedClosed}
          statuses={allStatuses}
          activeId={placement?.columnId}
          onExpand={(id) => setOverrides((current) => new Map(current).set(id, true))}
          renderColumn={renderColumn}
        />
        <TaskKeyboardFeedback name={keyboard.lifted?.name} announcement={keyboard.announcement} />
      </section>
    </DragSurface>
  );
}
