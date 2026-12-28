import {
  DEFAULT_TASK_STATUSES,
  resolveTaskStatus,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import { useRef, useState, type ComponentProps } from "react";

import { DragLayoutTransition, DragSurface } from "../../ui/drag-and-drop.tsx";
import { cn } from "../../ui/index.ts";
import type { ProjectTaskKanbanProps } from "./project-task-kanban-props.ts";
import { BoardCardMoveMenu } from "./task-board-card-move-menu.tsx";
import { TaskBoardColumnCards } from "./task-board-column-cards.tsx";
import {
  BOARD_COLUMN_WIDTH_CLASS,
  BoardColumnHeader,
  BoardColumnMoveFeedback,
  BoardGap,
  DraggableTaskKanbanCard,
  StatusDropColumn,
  isClosed,
} from "./task-board-column.tsx";
import { TaskBoardDragOverlay } from "./task-board-drag-overlay.tsx";
import { logicalTaskCells } from "./task-board-keyboard.ts";
import {
  projectTaskBoardColumns,
  taskBoardOccurrenceId,
  type TaskBoardColumn,
} from "./task-board-projection.ts";
import {
  boardCardSelection,
  boardEdgeSelectionGroups,
  boardTaskOccurrences,
  liftBoardSelection,
  planBoardOccurrenceMove,
  selectedBoardOccurrences,
  type BoardDragSelection,
  type BoardPlacement,
} from "./task-board-selection.ts";
import { TaskBoardGrid, toggleCollapsedLane } from "./task-board-swimlanes.tsx";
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
  lanes,
  grouping = "status",
  members,
  projects,
  selection,
  updates,
}: ProjectTaskKanbanProps) {
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [collapsedLanes, setCollapsedLanes] = useState<ReadonlySet<string>>(() => new Set());
  const [dragged, setDragged] = useState<BoardDragSelection | null>(null);
  const [placement, setPlacement] = useState<BoardPlacement | null>(null);
  const board = useRef<HTMLElement>(null);
  const { panning, ...panHandlers } = useTaskBoardPan();
  const allStatuses = statuses.length > 0 ? statuses : DEFAULT_TASK_STATUSES;
  const statusById = new Map(allStatuses.map((status) => [status.id, status]));
  const ordered =
    columns ?? projectTaskBoardColumns({ groups, grouping, statuses: allStatuses, ordering });
  const cells = lanes?.flatMap(({ cells }) => cells) ?? ordered;
  const moveTargets = lanes?.flatMap(({ menuCells }) => menuCells) ?? menuColumns ?? ordered;
  const projected = boardTaskOccurrences(cells);
  const occurrences = new Map(projected.map((occurrence) => [occurrence.id, occurrence]));
  const columnsById = new Map(cells.map((column) => [column.id, column]));
  const closed = ordered.filter(
    (column) => isClosed(column) && (!hasFilters || column.tasks.length > 0),
  );
  const setExpanded = (id: string, expanded: boolean) =>
    setOverrides((current) => new Map(current).set(id, expanded));
  const isExpanded = (id: string) => overrides.get(id) ?? onlyClosed;
  const openColumns = ordered.filter((column) => !isClosed(column));
  const expandedClosed = closed.filter((status) => isExpanded(status.id));
  const collapsedClosed = closed.filter((status) => !isExpanded(status.id));
  const displayColumns = [...openColumns, ...expandedClosed, ...collapsedClosed];
  const visible = boardTaskOccurrences(
    (lanes
      ? lanes.filter(({ header }) => !collapsedLanes.has(header.id)).flatMap(({ cells }) => cells)
      : ordered
    ).filter(
      (column) =>
        !isClosed(column) ||
        ((overrides.get(column.baseColumnId ?? column.id) ?? onlyClosed) &&
          (!hasFilters || column.tasks.length > 0)),
    ),
  );
  const [focusTarget, setFocusTarget] = useState<{ columnId: string; taskId: string }>();
  const restoreFocus = useTaskMoveFocus(board);
  const keyboard = useTaskBoardKeyboard({
    cells: logicalTaskCells(displayColumns, lanes),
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
          setExpanded(column.baseColumnId ?? columnId, true);
          const lane = lanes?.find(({ cells }) => cells.some(({ id }) => id === columnId));
          if (lane)
            setCollapsedLanes((current) => {
              const next = new Set(current);
              next.delete(lane.header.id);
              return next;
            });
          setFocusTarget({ columnId, taskId });
          restoreFocus({ occurrence: taskBoardOccurrenceId(taskId, column), taskId });
        }
        onBoardMove?.(positions);
      }
      setDragged(null);
      setPlacement(null);
    },
  });
  const draggedSource = dragged && occurrences.get(dragged.id);
  const pinnedTaskIds = draggedSource ? new Set([draggedSource.task.id]) : undefined;

  const pointer = useTaskBoardPointer({ ordering, dragged, placement, columnsById, setPlacement });

  function plan(occurrenceId: string, target: NonNullable<typeof placement>) {
    return planBoardOccurrenceMove({
      source: occurrences.get(occurrenceId),
      moving: dragged?.id === occurrenceId ? dragged.occurrences : undefined,
      destination:
        columnsById.get(target.columnId) ?? moveTargets.find(({ id }) => id === target.columnId),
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
      hasNews: updates?.has(task.id) ?? false,
      labels,
      occurrenceId: taskBoardOccurrenceId(task.id, column),
      hideOwner: column.group.dimension === "owner" || column.lane?.dimension === "owner",
      excludedLabelId:
        column.label?.id ??
        (column.lane?.dimension.startsWith("label") ? (column.lane.value ?? undefined) : undefined),
      now,
      ownerName: task.ownerId ? (memberNameById.get(task.ownerId) ?? "Former member") : null,
      onOpen: () => onOpenTask(task),
      onChangeStatus: (id) => onChangeStatus(task, id),
    };
  }

  function renderColumn(column: TaskBoardColumn, collapsible: boolean, inLane = false) {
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
        name={column.laneName ? `${column.laneName}, ${name}` : name}
        className={cn(
          "flex min-h-0 flex-col rounded-card bg-fill-faint",
          BOARD_COLUMN_WIDTH_CLASS,
          inLane && "max-h-96 min-h-14 pt-1.5",
          column.group.dimension.startsWith("label") &&
            column.group.value === null &&
            // Without lanes this column stays at the right edge, so it leaves room for the others.
            cn("border-s border-line-hair", !inLane && "max-w-[45%]"),
          active && result?.allowed && "ring-1 ring-accent ring-inset",
          result && !result.allowed && (!sortedSource || active) && "opacity-50",
        )}
      >
        {!inLane && (
          <BoardColumnHeader
            column={column}
            statuses={allStatuses}
            memberNameById={memberNameById}
            onCollapse={collapsible ? () => setExpanded(id, false) : undefined}
          />
        )}
        <BoardColumnMoveFeedback
          result={result}
          sortedSource={!!sortedSource}
          active={active}
          ordering={ordering}
          onSwitchToManual={onSwitchToManual}
          byLabel={column.group.dimension.startsWith("label")}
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
                  onMoveToEdge
                    ? (edge) => {
                        const source = occurrences.get(occurrenceId);
                        const moving =
                          source &&
                          selectedBoardOccurrences(source, projected, selection, ordering);
                        if (!moving) return;
                        onMoveToEdge(
                          tasks,
                          task.id,
                          edge,
                          boardEdgeSelectionGroups(moving, columnsById),
                        );
                      }
                    : undefined
                }
                moveMenu={
                  canMutate && (
                    <BoardCardMoveMenu
                      task={task}
                      column={column}
                      columns={moveTargets}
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
        if (location && target && dragged?.id === location.sourceId) {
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
        <TaskBoardGrid
          lanes={lanes}
          columns={displayColumns}
          openColumns={openColumns}
          expandedClosed={expandedClosed}
          collapsedClosed={collapsedClosed}
          collapsedLanes={collapsedLanes}
          keyboardTarget={keyboard.lifted ? placement?.columnId : undefined}
          activeId={placement?.columnId}
          statuses={allStatuses}
          memberNameById={memberNameById}
          onToggleLane={(id) => setCollapsedLanes((current) => toggleCollapsedLane(current, id))}
          onToggleColumn={setExpanded}
          renderColumn={renderColumn}
          preview={(column) => (dragged ? plan(dragged.id, { columnId: column.id }) : undefined)}
          panning={panning}
          panHandlers={panHandlers}
        />
        <DragLayoutTransition
          root={board}
          itemAttribute="data-task-board-card"
          dragging={dragged !== null}
          layout={displayColumns}
        />
        <TaskKeyboardFeedback name={keyboard.lifted?.name} announcement={keyboard.announcement} />
      </section>
    </DragSurface>
  );
}
