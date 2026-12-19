import { DEFAULT_TASK_STATUSES, resolveTaskStatus, type TaskRow } from "@sigo/tasks/contract";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Ellipsis } from "lucide-react";
import { useRef, useState, type DragEvent } from "react";

import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import type { ProjectTaskKanbanProps } from "./project-task-kanban.tsx";
import { TaskKanbanCard } from "./task-kanban-card.tsx";
import { planLabelColumnMove } from "./task-kanban-move.ts";
import { TaskLabelDot } from "./task-label-chip.tsx";
import type { WorkspaceTaskLabels } from "./task-label-controls.tsx";
import type { TaskLabelSection } from "./task-label-grouping.ts";

interface LabelBoardProps extends Omit<
  ProjectTaskKanbanProps,
  "groups" | "hasFilters" | "onlyClosed"
> {
  readonly sections: readonly TaskLabelSection[];
  readonly labels: WorkspaceTaskLabels;
  readonly scopeId: string | undefined;
}

export function TaskLabelKanban(props: LabelBoardProps) {
  const { sections, labels, canMutate, scopeId, tasksById } = props;
  const [dragged, setDragged] = useState<{
    readonly id: string;
    readonly source: TaskLabelSection;
  } | null>(null);
  const [target, setTarget] = useState<string | null | undefined>(undefined);
  const last = sections.at(-1);

  function resetDrag() {
    setDragged(null);
    setTarget(undefined);
  }

  function getMove(id: string, source: TaskLabelSection, destination: TaskLabelSection) {
    const task = tasksById.get(id);
    return task && planLabelColumnMove(task, source, destination, labels, scopeId);
  }

  function commit(id: string, source: TaskLabelSection, destination: TaskLabelSection) {
    if (!canMutate) return;
    const task = tasksById.get(id);
    const move = getMove(id, source, destination);
    if (!task || !move) return;
    const edit = labels.startEdit(task);
    edit.replace(move);
    edit.finish();
  }

  function renderColumn(column: TaskLabelSection) {
    const id = column.label?.id ?? null;
    const preview =
      dragged && id === target ? getMove(dragged.id, dragged.source, column)?.preview : undefined;
    return (
      <section
        key={id ?? "no-labels"}
        aria-label={column.name}
        onDragOver={(event) => {
          if (!canMutate || !dragged || !getMove(dragged.id, dragged.source, column)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setTarget(id);
        }}
        onDragLeave={(event) => {
          if (
            !(event.relatedTarget instanceof Node) ||
            !event.currentTarget.contains(event.relatedTarget)
          )
            setTarget((current) => (current === id ? undefined : current));
        }}
        onDrop={(event) => {
          if (!dragged || !canMutate) return;
          event.preventDefault();
          commit(dragged.id, dragged.source, column);
          resetDrag();
        }}
        className={cn(
          "flex min-h-0 w-59 max-w-[45%] flex-none flex-col rounded-card bg-fill-faint",
          column.label === null && "border-s border-line-hair",
          preview && "ring-1 ring-accent ring-inset",
        )}
      >
        <h2 className="m-0 flex h-9 flex-none items-center gap-2 px-3 text-body font-semibold text-fg">
          {column.label ? (
            <TaskLabelDot color={column.label.color} archived={column.label.archivedAt !== null} />
          ) : (
            <span
              aria-hidden="true"
              className="size-2.5 rounded-capsule border border-dashed border-fg-subtle"
            />
          )}
          <span className="truncate" title={column.name}>
            {column.name}
          </span>
          <span className="font-normal text-fg-subtle tabular-nums">{column.tasks.length}</span>
        </h2>
        {preview && (
          <div
            role="status"
            className="mx-1.5 mb-1.5 grid min-h-16 place-items-center rounded-inner border border-dashed border-accent bg-fill-selected p-2 text-center text-label font-medium text-fg"
          >
            {preview}
          </div>
        )}
        <LabelColumnCards
          column={column}
          {...props}
          draggedId={dragged?.source.label?.id === column.label?.id ? dragged?.id : undefined}
          onDragStart={(event, task) => {
            if (!canMutate) return;
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", task.identifier ?? task.title);
            setDragged({ id: task.id, source: column });
          }}
          onDragEnd={resetDrag}
          moveMenu={
            canMutate
              ? (task) => (
                  <LabelColumnMoveMenu
                    title={task.title}
                    destinations={sections}
                    planMove={(destination) => getMove(task.id, column, destination)}
                    onMove={(destination) => commit(task.id, column, destination)}
                    onMoveToEdge={
                      props.onMoveToEdge
                        ? (edge) => props.onMoveToEdge?.(column.tasks, task.id, edge)
                        : undefined
                    }
                  />
                )
              : undefined
          }
        />
      </section>
    );
  }

  return (
    <section
      aria-label="Task Kanban"
      className="flex min-h-0 flex-1 gap-2 overflow-hidden px-3 pb-3"
    >
      <div className="flex min-w-0 flex-1 gap-2 overflow-x-auto">
        {sections.slice(0, -1).map(renderColumn)}
      </div>
      {last && renderColumn(last)}
    </section>
  );
}

function LabelColumnMoveMenu({
  title,
  destinations,
  planMove,
  onMove,
  onMoveToEdge,
}: {
  readonly title: string;
  readonly destinations: readonly TaskLabelSection[];
  readonly planMove: (destination: TaskLabelSection) => ReturnType<typeof planLabelColumnMove>;
  readonly onMove: (destination: TaskLabelSection) => void;
  readonly onMoveToEdge?:
    | ((edge: import("@sigo/tasks/contract").ManualOrderEdge) => void)
    | undefined;
}) {
  const [open, setOpen] = useState(false);
  const seenMoves = new Set<string>();
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Move ${title} to another label column`}
          className="relative z-10 grid size-5 flex-none cursor-pointer place-items-center rounded-inner border-0 bg-transparent p-0 text-fg-muted outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <Ellipsis aria-hidden="true" className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label="Move to label column" align="end">
        {open &&
          destinations.map((destination) => {
            const move = planMove(destination);
            if (!move) return null;
            // A card already in another column can reach the same labels through several drop targets.
            const key = JSON.stringify([move.added, move.removed]);
            if (seenMoves.has(key)) return null;
            seenMoves.add(key);
            return (
              <DropdownMenuItem key={key} onSelect={() => onMove(destination)}>
                {move.preview}
              </DropdownMenuItem>
            );
          })}
        {onMoveToEdge && (
          <>
            <DropdownMenuItem onSelect={() => onMoveToEdge("top")}>Move to top</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onMoveToEdge("bottom")}>
              Move to bottom
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function LabelColumnCards({
  column,
  statuses,
  labels,
  tasksById,
  progressByParent,
  canMutate,
  memberNameById,
  now,
  onOpenTask,
  onChangeStatus,
  onMoveToEdge,
  onDragStart,
  onDragEnd,
  moveMenu,
  draggedId,
}: LabelBoardProps & {
  readonly column: TaskLabelSection;
  readonly draggedId?: string | undefined;
  readonly onDragStart: (event: DragEvent, task: TaskRow) => void;
  readonly onDragEnd: () => void;
  readonly moveMenu?: ((task: TaskRow) => React.ReactNode) | undefined;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line react-hooks-js/incompatible-library, react/incompatible-library -- The virtualizer is used locally and never passed to memoized children.
  const virtualizer = useVirtualizer({
    count: column.tasks.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => 108,
    initialRect: { width: 236, height: 640 },
    overscan: 5,
    getItemKey: (index) => column.tasks[index]?.id ?? index,
  });
  const measured = virtualizer.getVirtualItems();
  const fallback =
    measured.length === 0
      ? column.tasks.slice(0, 10).map((task, index) => ({
          key: task.id,
          index,
          start: index * 108,
        }))
      : undefined;
  const allStatuses = statuses.length ? statuses : DEFAULT_TASK_STATUSES;
  const byStatus = new Map(allStatuses.map((status) => [status.id, status]));
  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-1.5 pt-1 pb-2">
      <div
        className="relative"
        style={{ height: fallback ? fallback.length * 108 : virtualizer.getTotalSize() }}
      >
        {(fallback ?? measured).map((item) => {
          const task = column.tasks[item.index];
          if (!task) return null;
          const status = resolveTaskStatus(task.statusId, byStatus);
          if (!status) return null;
          return (
            <div
              key={item.key}
              ref={virtualizer.measureElement}
              data-index={item.index}
              style={{ top: item.start }}
              className={cn("absolute inset-x-0 pb-1.5", draggedId === task.id && "opacity-25")}
            >
              <TaskKanbanCard
                task={task}
                status={status}
                statuses={allStatuses}
                parent={task.parentTaskId === null ? undefined : tasksById.get(task.parentTaskId)}
                progress={progressByParent.get(task.id)}
                canMutate={canMutate}
                now={now}
                labels={labels}
                excludedLabelId={column.label?.id}
                moveMenu={moveMenu?.(task)}
                ownerName={
                  task.ownerId ? (memberNameById.get(task.ownerId) ?? "Former member") : null
                }
                onOpen={() => onOpenTask(task)}
                onChangeStatus={(id) => onChangeStatus(task, id)}
                onMoveToEdge={
                  onMoveToEdge ? (edge) => onMoveToEdge(column.tasks, task.id, edge) : undefined
                }
                onDragStart={(event) => onDragStart(event, task)}
                onDragEnd={onDragEnd}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
