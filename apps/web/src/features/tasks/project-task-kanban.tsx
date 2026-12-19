import {
  DEFAULT_TASK_STATUSES,
  resolveTaskStatus,
  TASK_ORDERING_LABELS,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import { ChevronLeft } from "lucide-react";
import { Fragment, useMemo, useRef, useState, type ComponentProps } from "react";

import { DragSurface, useDragLayoutTransition } from "../../ui/drag-and-drop.tsx";
import { cn } from "../../ui/index.ts";
import type { ProjectTaskKanbanProps } from "./project-task-kanban-props.ts";
import { BoardCardMoveMenu } from "./task-board-card-move-menu.tsx";
import {
  BoardColumnHeading,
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
  boardDragDestination,
  boardMovePreview,
  boardTaskOccurrences,
  liftBoardSelection,
  planBoardOccurrenceMove,
  type BoardDragSelection,
  type BoardPlacement,
} from "./task-board-selection.ts";
import { TaskKanbanCard } from "./task-kanban-card.tsx";
import { TaskKeyboardFeedback, useTaskMoveFocus } from "./task-keyboard-feedback.tsx";
import { useTaskBoardKeyboard } from "./use-task-board-keyboard.ts";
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
  useDragLayoutTransition(board, dragged !== null, "data-task-board-card");
  const allStatuses = statuses.length > 0 ? statuses : DEFAULT_TASK_STATUSES;
  const statusById = new Map(allStatuses.map((status) => [status.id, status]));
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
  const visible = boardTaskOccurrences([...openColumns, ...expandedClosed]);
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
          restoreFocus(taskBoardOccurrenceId(taskId, column));
        }
        onBoardMove?.(positions);
      }
      setDragged(null);
      setPlacement(null);
    },
  });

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
    const count = tasks.length;
    const taskWord = count === 1 ? "Task" : "Tasks";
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
        <h2 className="m-0 flex h-9 flex-none items-center gap-2 px-2 text-body font-semibold text-fg">
          <BoardColumnHeading
            column={column}
            statuses={allStatuses}
            memberNameById={memberNameById}
          />
          <span className="font-normal text-fg-subtle tabular-nums">{String(count)}</span>
          {collapsible && (
            <button
              type="button"
              aria-expanded="true"
              aria-label={`${name} ${String(count)} ${taskWord}, hide column`}
              onClick={() => setOverrides((current) => new Map(current).set(id, false))}
              className="ml-auto grid size-6 shrink-0 cursor-pointer place-items-center rounded-inner border-0 bg-transparent p-0 text-fg-subtle outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
            >
              <ChevronLeft aria-hidden="true" className="size-3.5" />
            </button>
          )}
        </h2>
        {sortedSource && (
          <div className="mx-1.5 mb-1.5 flex flex-col items-center gap-1 text-label text-fg-muted">
            <span>{`Sorted by ${TASK_ORDERING_LABELS[ordering]}`}</span>
            <button
              type="button"
              className="cursor-pointer border-0 bg-transparent p-0 text-accent"
              onClick={onSwitchToManual}
            >
              Switch to Manual
            </button>
          </div>
        )}
        {result && !result.allowed && !sortedSource && (
          <div className="px-2 py-1 text-center text-label text-fg-muted">{result.reason}</div>
        )}
        {active && result?.allowed && result.lines.length > 0 && (
          <div
            className={cn(
              "mx-1.5 rounded-inner bg-accent/10 px-2 py-2 text-center text-label text-fg",
              column.group.dimension.startsWith("label") &&
                "mb-1.5 grid min-h-16 place-items-center border border-dashed border-accent bg-fill-selected font-medium",
            )}
            role="status"
          >
            {boardMovePreview(result.lines, dragged?.taskIds.size ?? 1).map((line) => (
              <div key={line}>{line}</div>
            ))}
          </div>
        )}
        <div className="flex min-h-0 flex-col gap-1.5 overflow-y-auto px-1.5 pt-1 pb-2">
          {tasks.map((task) => {
            const occurrenceId = taskBoardOccurrenceId(task.id, column);
            const taskStatus = status ?? resolveTaskStatus(task.statusId, statusById);
            if (!taskStatus) return null;
            return (
              <Fragment key={task.id}>
                {showGap && placement.beforeTaskId === task.id && renderLanding()}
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
              </Fragment>
            );
          })}
          {showGap && !placement.beforeTaskId && renderLanding()}
        </div>
      </StatusDropColumn>
    );
  }

  return (
    <DragSurface
      onStart={(id, bounds) =>
        setDragged(liftBoardSelection(id, projected, selection, ordering, board.current, bounds))
      }
      onMove={(location) => {
        const next = boardDragDestination(location, ordering, dragged, placement);
        setPlacement((current) =>
          current?.columnId === next?.columnId && current?.beforeTaskId === next?.beforeTaskId
            ? current
            : next,
        );
      }}
      onEnd={(location) => {
        const target = location && boardDragDestination(location, ordering, dragged, placement);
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
        data-task-board-dragging={dragged ? "true" : undefined}
        aria-label="Task Kanban"
        className="relative flex min-h-0 flex-1 gap-2 overflow-hidden px-3 pb-3"
      >
        <div data-slot="task-kanban-scroll" className="flex min-w-0 flex-1 gap-2 overflow-x-auto">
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
