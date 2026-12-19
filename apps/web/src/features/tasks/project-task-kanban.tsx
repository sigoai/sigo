import {
  DEFAULT_TASK_STATUSES,
  isStatusCategoryClosed,
  orderTaskStatusesForBoard,
  resolveTaskStatus,
  planTaskBoardMove,
  TASK_ORDERING_LABELS,
  type TaskOrdering,
  type TaskBoardPosition,
  type SubTaskProgress,
  type TaskCategoryGroup,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import { ChevronLeft, Ellipsis } from "lucide-react";
import {
  Fragment,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type CSSProperties,
} from "react";

import {
  DragSurface,
  useDragItem,
  useDragLayoutTransition,
  useDropTarget,
  type DragLocation,
} from "../../ui/drag-and-drop.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  cn,
} from "../../ui/index.ts";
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
  const tasksByStatus = new Map<string, TaskRow[]>();
  for (const group of groups) {
    for (const task of group.tasks) {
      const statusId = resolveTaskStatus(task.statusId, statusById)?.id ?? task.statusId;
      const tasks = tasksByStatus.get(statusId);
      if (tasks) tasks.push(task);
      else tasksByStatus.set(statusId, [task]);
    }
  }
  // Kanban keeps settings order: Backlog through Canceled, one column per live status.
  const ordered = orderTaskStatusesForBoard(allStatuses);
  const closed = ordered.filter(
    (status) =>
      isStatusCategoryClosed(status.category) && (!hasFilters || tasksByStatus.has(status.id)),
  );
  const isExpanded = (id: string) => overrides.get(id) ?? onlyClosed;
  const openColumns = ordered.filter((status) => !isStatusCategoryClosed(status.category));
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
        card.dataset.taskBoardCard !== location.sourceId && location.y < rect.top + rect.height / 2
      );
    })?.dataset.taskBoardCard;
    return { columnId: location.targetId, ...(before && { beforeTaskId: before }) };
  }

  function plan(taskId: string, target: NonNullable<typeof placement>) {
    const task = tasksById.get(taskId);
    return planTaskBoardMove({
      tasks: task ? [task] : [],
      destination: {
        column: { dimension: "status", value: target.columnId },
        ...(target.beforeTaskId && { beforeTaskId: target.beforeTaskId }),
      },
      destinationTasks: tasksByStatus.get(target.columnId) ?? [],
      statuses: allStatuses,
      ordering,
      canMutate,
    });
  }

  function cardProps(task: TaskRow, status: TaskStatusRow): ComponentProps<typeof TaskKanbanCard> {
    return {
      task,
      status,
      statuses: allStatuses,
      parent: task.parentTaskId === null ? undefined : tasksById.get(task.parentTaskId),
      progress: progressByParent.get(task.id),
      canMutate,
      labels,
      now,
      ownerName: task.ownerId ? (memberNameById.get(task.ownerId) ?? "Former member") : null,
      onOpen: () => onOpenTask(task),
      onChangeStatus: (id) => onChangeStatus(task, id),
    };
  }

  function renderColumn(status: TaskStatusRow, collapsible: boolean) {
    const tasks = tasksByStatus.get(status.id) ?? [];
    const count = tasks.length;
    const taskWord = count === 1 ? "Task" : "Tasks";
    const result = dragged
      ? plan(dragged.id, placement?.columnId === status.id ? placement : { columnId: status.id })
      : undefined;
    const active = placement?.columnId === status.id;
    const sortedSource =
      dragged && ordering !== "manual" && tasks.some(({ id }) => id === dragged.id);
    const showGap = active && result?.allowed && ordering === "manual" && !!result.positions.length;
    return (
      <StatusDropColumn
        key={status.id}
        id={status.id}
        name={status.name}
        // 13.333333rem at the 15px app root equals the designed 200px card column without a raw px literal.
        className={cn(
          "flex min-h-0 w-[13.333333rem] flex-none flex-col rounded-card bg-fill-faint",
          active && result?.allowed && "ring-1 ring-accent ring-inset",
          result && !result.allowed && (!sortedSource || active) && "opacity-50",
        )}
      >
        <h2 className="m-0 flex h-9 flex-none items-center gap-2 px-2 text-body font-semibold text-fg">
          <TaskStatusGlyph status={status} statuses={allStatuses} />
          <span className="truncate" title={status.name}>
            {status.name}
          </span>
          <span className="font-normal text-fg-subtle tabular-nums">{String(count)}</span>
          {collapsible && (
            <button
              type="button"
              aria-expanded="true"
              aria-label={`${status.name} ${String(count)} ${taskWord}, hide column`}
              onClick={() => setOverrides((current) => new Map(current).set(status.id, false))}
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
            className="mx-1.5 rounded-inner bg-accent/10 px-2 py-2 text-center text-label text-fg"
            role="status"
          >
            {result.lines.map((line) => (
              <div key={line}>{line}</div>
            ))}
          </div>
        )}
        <div className="flex min-h-0 flex-col gap-1.5 overflow-y-auto px-1.5 pt-1 pb-2">
          {tasks.map((task) => (
            <Fragment key={task.id}>
              {showGap && placement.beforeTaskId === task.id && (
                <BoardGap height={dragged?.height ?? 0} />
              )}
              <DraggableTaskKanbanCard
                {...cardProps(task, status)}
                onMoveToEdge={
                  onMoveToEdge ? (edge) => onMoveToEdge(tasks, task.id, edge) : undefined
                }
                moveMenu={
                  onMoveToEdge && (
                    <DropdownMenu modal={false}>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          aria-label={`Move ${task.title}`}
                          className="relative z-10 grid size-5 flex-none cursor-pointer place-items-center rounded-inner border-0 bg-transparent p-0 text-fg-muted outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus"
                        >
                          <Ellipsis aria-hidden="true" className="size-4" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" aria-label="Move to">
                        <DropdownMenuItem onSelect={() => onMoveToEdge(tasks, task.id, "top")}>
                          Move to top
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => onMoveToEdge(tasks, task.id, "bottom")}>
                          Move to bottom
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )
                }
              />
            </Fragment>
          ))}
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
        const task = tasksById.get(id);
        const status = task && resolveTaskStatus(task.statusId, statusById);
        return (
          task &&
          status && (
            <div
              inert
              className="pointer-events-none scale-[1.03] rounded-inner shadow-overlay motion-reduce:scale-100"
            >
              <TaskKanbanCard {...cardProps(task, status)} />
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
          {openColumns.map((status) => renderColumn(status, false))}
        </div>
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
                {collapsedClosed.map((status) => {
                  const count = tasksByStatus.get(status.id)?.length ?? 0;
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

function StatusDropColumn({
  id,
  name,
  className,
  children,
}: {
  id: string;
  name: string;
  className: string;
  children: ReactNode;
}) {
  const { ref } = useDropTarget(id);
  return (
    <section ref={ref} aria-label={name} className={className}>
      {children}
    </section>
  );
}

function CollapsedDropColumn({
  id,
  active,
  className,
  ...props
}: ComponentProps<"button"> & { id: string; active: boolean }) {
  const { ref } = useDropTarget(id);
  return (
    <button
      ref={ref}
      type="button"
      className={cn(className, active && "ring-1 ring-accent ring-inset")}
      {...props}
    />
  );
}

function DraggableTaskKanbanCard(props: ComponentProps<typeof TaskKanbanCard>) {
  const { ref, isDragSource } = useDragItem(props.task.id, !props.canMutate);
  return <TaskKanbanCard {...props} dragRef={ref} ghost={isDragSource} />;
}

function BoardGap({ height }: { height: number }) {
  return (
    <div
      aria-hidden="true"
      data-active-board-gap
      className="h-(--drag-gap-height) shrink-0 rounded-inner border border-dashed border-accent transition-[height] duration-150 motion-reduce:transition-none starting:h-0"
      style={{ "--drag-gap-height": `${height}px` } as CSSProperties}
    />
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
}
