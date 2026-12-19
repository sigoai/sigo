import {
  DEFAULT_TASK_STATUSES,
  resolveTaskStatus,
  planTaskBoardMove,
  TASK_ORDERING_LABELS,
  type TaskOrdering,
  type TaskBoardPosition,
  type SubTaskProgress,
  type TaskCategoryGroup,
  type TaskRow,
  type TaskStatusRow,
  type TaskBoardMember,
  type TaskBoardGrouping,
} from "@sigo/tasks/contract";
import type { WorkspaceProject } from "@sigo/workspaces/contract";
import { ChevronLeft } from "lucide-react";
import { Fragment, useMemo, useRef, useState, type ComponentProps } from "react";

import {
  DragSurface,
  useDragLayoutTransition,
  type DragLocation,
} from "../../ui/drag-and-drop.tsx";
import { cn } from "../../ui/index.ts";
import { BoardCardMoveMenu } from "./task-board-card-move-menu.tsx";
import {
  BoardColumnHeading,
  BoardGap,
  CollapsedDropColumn,
  DraggableTaskKanbanCard,
  StatusDropColumn,
  isClosed,
} from "./task-board-column.tsx";
import {
  projectTaskBoardColumns,
  taskBoardOccurrenceId,
  type TaskBoardColumn,
} from "./task-board-projection.ts";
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
  ordering = "priority",
  onSwitchToManual,
  onBoardMove,
  labels,
  columns,
  grouping = "status",
  members,
  projects,
}: ProjectTaskKanbanProps) {
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [dragged, setDragged] = useState<{ id: string; height: number } | null>(null);
  const [placement, setPlacement] = useState<{ columnId: string; beforeTaskId?: string } | null>(
    null,
  );
  const board = useRef<HTMLElement>(null);
  useDragLayoutTransition(board, dragged !== null, "data-task-board-card");
  const allStatuses = statuses.length > 0 ? statuses : DEFAULT_TASK_STATUSES;
  const statusById = new Map(allStatuses.map((status) => [status.id, status]));
  const ordered = useMemo(
    () => columns ?? projectTaskBoardColumns({ groups, grouping, statuses: allStatuses, ordering }),
    [columns, groups, grouping, allStatuses, ordering],
  );
  const occurrences = useMemo(
    () =>
      new Map(
        ordered.flatMap((column) =>
          column.tasks.map(
            (task) => [taskBoardOccurrenceId(task.id, column), { task, column }] as const,
          ),
        ),
      ),
    [ordered],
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

  function destination(location: DragLocation) {
    if (!location.targetId || !location.targetElement) return null;
    if (ordering !== "manual") return { columnId: location.targetId };
    const cards = Array.from(
      location.targetElement.querySelectorAll<HTMLElement>("[data-task-board-card]"),
    );
    const gap = location.targetElement.querySelector<HTMLElement>("[data-active-board-gap]");
    const bounds = gap?.getBoundingClientRect();
    if (
      placement?.columnId === location.targetId &&
      bounds &&
      location.y >= bounds.top &&
      location.y <= bounds.bottom
    )
      return placement;
    const before = cards.find((card) => {
      const rect = card.getBoundingClientRect();
      return (
        card.dataset.taskId !== occurrences.get(location.sourceId)?.task.id &&
        location.y < rect.top + rect.height / 2
      );
    })?.dataset.taskId;
    return { columnId: location.targetId, ...(before && { beforeTaskId: before }) };
  }

  function plan(occurrenceId: string, target: NonNullable<typeof placement>) {
    const source = occurrences.get(occurrenceId);
    const column = columnsById.get(target.columnId);
    if (!source || !column)
      return { allowed: false as const, reason: "Task is no longer available" };
    return planTaskBoardMove({
      tasks: [source.task],
      sourceGroups: new Map([[source.task.id, { column: source.column.group }]]),
      destination: {
        column: column.group,
        ...(target.beforeTaskId && { beforeTaskId: target.beforeTaskId }),
      },
      destinationTasks: column.tasks,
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
      dragged && ordering !== "manual" && occurrences.get(dragged.id)?.column.id === id;
    const showGap = active && result?.allowed && ordering === "manual" && !!result.positions.length;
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
            {result.lines.map((line) => (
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
                {showGap && placement.beforeTaskId === task.id && (
                  <BoardGap height={dragged?.height ?? 0} />
                )}
                <DraggableTaskKanbanCard
                  {...cardProps(task, taskStatus, column)}
                  onMoveToEdge={
                    onMoveToEdge ? (edge) => onMoveToEdge(tasks, task.id, edge) : undefined
                  }
                  moveMenu={
                    canMutate && (
                      <BoardCardMoveMenu
                        task={task}
                        column={column}
                        columns={ordered}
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
          {showGap && !placement.beforeTaskId && <BoardGap height={dragged?.height ?? 0} />}
        </div>
      </StatusDropColumn>
    );
  }

  return (
    <DragSurface
      onStart={(id, bounds) => setDragged({ id, height: bounds?.height ?? 0 })}
      onMove={(location) => {
        const next = destination(location);
        setPlacement((current) =>
          current?.columnId === next?.columnId && current?.beforeTaskId === next?.beforeTaskId
            ? current
            : next,
        );
      }}
      onEnd={(location) => {
        const target = location && destination(location);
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
        return (
          task &&
          status &&
          occurrence && (
            <div
              inert
              className="pointer-events-none scale-[1.03] rounded-inner shadow-overlay motion-reduce:scale-100"
            >
              <TaskKanbanCard {...cardProps(task, status, occurrence.column)} />
            </div>
          )
        );
      }}
    >
      <section
        ref={board}
        aria-label="Task Kanban"
        className="flex min-h-0 flex-1 gap-2 overflow-hidden px-3 pb-3"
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
                {collapsedClosed.map((column) => {
                  const status = column.status!;
                  const count = column.tasks.length;
                  const taskWord = count === 1 ? "Task" : "Tasks";
                  return (
                    <CollapsedDropColumn
                      key={status.id}
                      id={status.id}
                      active={placement?.columnId === status.id}
                      aria-expanded="false"
                      onClick={() =>
                        setOverrides((current) => new Map(current).set(status.id, true))
                      }
                      className="flex w-[2.4rem] shrink-0 cursor-pointer flex-col items-center gap-2 rounded-card border-0 bg-fill-faint py-3 text-label text-fg-muted outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset"
                    >
                      <TaskStatusGlyph status={status} statuses={allStatuses} />
                      <span className="font-medium [writing-mode:vertical-rl]">{status.name}</span>
                      <span className="tabular-nums">{String(count)}</span>
                      <span className="sr-only">{taskWord}, show column</span>
                    </CollapsedDropColumn>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>
    </DragSurface>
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
  readonly ordering?: TaskOrdering;
  readonly onSwitchToManual?: () => void;
  readonly onBoardMove?: (positions: readonly TaskBoardPosition[]) => void;
  readonly onMoveToEdge?: MoveTaskToEdge | undefined;
  readonly labels?: WorkspaceTaskLabels | undefined;
  readonly columns?: readonly TaskBoardColumn[] | undefined;
  readonly grouping?: TaskBoardGrouping | undefined;
  readonly members?: readonly TaskBoardMember[] | undefined;
  readonly projects?: ReadonlyMap<string, WorkspaceProject> | undefined;
}
