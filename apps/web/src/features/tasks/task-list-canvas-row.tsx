import { buildPageAddress } from "@sigo/commands";
import type { SubjectUpdate } from "@sigo/comments/contract";
import {
  resolveTaskStatus,
  type ManualOrderEdge,
  type SubTaskProgress,
  type TaskBoardMovePlan,
  type TaskMatch,
  type TaskOrdering,
  type TaskPriority,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceProject } from "@sigo/workspaces/contract";
import { Link } from "@tanstack/react-router";
import { memo } from "react";

import { cn } from "../../ui/index.ts";
import { officialService } from "../account/service-choice.ts";
import { DocumentIcon } from "../documents/document-icons.tsx";
import { displayDocumentTitle } from "../documents/document-tree-model.ts";
import { documentLink } from "../workspaces/workspaces-links.ts";
import { TaskMoveMenuItems } from "./task-board-card-move-menu.tsx";
import { ListDragRow, ListGroupDragNote, ListRowPlace } from "./task-list-drag-feedback.tsx";
import { TaskListGroupHeader } from "./task-list-group-header.tsx";
import { taskOccurrence, virtualItemKey, type VirtualListItem } from "./task-list-items.ts";
import {
  useIsActiveTaskRow,
  useTaskRowPicker,
  type ActiveTaskRow,
  type TaskListRowState,
} from "./task-list-row-state.ts";
import { TaskListRow, type TaskListRowProps } from "./task-list-row.tsx";
import {
  taskNewsText,
  TaskNewsTime,
  TaskRowEnd,
  taskRowSigns,
  TaskRowTitle,
} from "./task-news.tsx";
import { TaskRowNumber } from "./task-row-number.tsx";
import type { WaitingTasks } from "./task-waiting.tsx";
import type { TaskListMoveConfig, useTaskListMoves } from "./use-task-list-moves.ts";
import type { useTaskListSelection } from "./use-task-list-selection.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

type DocumentItem = Extract<VirtualListItem, { kind: "document" }>;
type TaskItem = Extract<VirtualListItem, { kind: "task" }>;

/** What every row of one list render shares. */
export interface TaskListRowView {
  readonly rowState: TaskListRowState;
  readonly display: {
    readonly tasksById: ReadonlyMap<string, TaskRow>;
    readonly projectsById: ReadonlyMap<string, WorkspaceProject>;
    readonly progressByParent: ReadonlyMap<string, SubTaskProgress>;
    readonly waitingByTask: WaitingTasks;
    readonly statusById: ReadonlyMap<string, TaskStatusRow>;
    readonly isProjectList: boolean;
    readonly updates: ReadonlyMap<string, SubjectUpdate>;
    readonly resolveActive: (selected: string | null) => ActiveTaskRow | null;
    /** Set while `Find in view` has a text. */
    readonly matchOf?: ((task: TaskRow) => TaskMatch | null) | undefined;
  };
  readonly actions: {
    readonly toggleClosedGroup: (statusId: string) => void;
    readonly toggleTask: (id: string) => void;
    readonly onOpenTask: (task: TaskRow) => void;
    readonly deleteTask: (task: TaskRow) => void;
    readonly moveToEdge?:
      | ((id: string, edge: ManualOrderEdge, occurrence?: string) => void)
      | undefined;
    readonly handleChangeStatus: (task: TaskRow, statusId: string) => void;
    readonly handleChangePriority: (task: TaskRow, priority: TaskPriority) => void;
    readonly handleChangeAssignee: (task: TaskRow, accountId: string | null) => void;
    readonly handleChangeDueDate: (task: TaskRow, dueDate: string | null) => void;
  };
  readonly selection: ReturnType<typeof useTaskListSelection>;
  readonly shared: Pick<
    TaskListRowProps,
    | "workspaceKey"
    | "widestNumber"
    | "showLastChange"
    | "statuses"
    | "members"
    | "onOpenProject"
    | "memberNameById"
    | "canMutate"
    | "labels"
    | "now"
  >;
  readonly move: TaskListMoveConfig | undefined;
  readonly moves: ReturnType<typeof useTaskListMoves>;
  readonly ordering: TaskOrdering;
  readonly movingIds: ReadonlySet<string>;
  readonly movingColumns: ReadonlySet<string>;
  /** The move that a drop at the current placement would make. */
  readonly active: TaskBoardMovePlan | undefined;
}

export function TaskListItemRow({
  item,
  view,
  preview = false,
}: {
  readonly item: TaskItem;
  readonly view: TaskListRowView;
  readonly preview?: boolean;
}) {
  const { rowState, display, actions, selection, shared, move, moves } = view;
  const { task, depth } = item;
  const { workspace, serviceOrigin } = useWorkspaceTasksSession();
  const href = buildPageAddress(
    {
      kind: "task",
      address: workspace.address,
      taskId: task.identifier ?? task.id,
      service: serviceOrigin,
    },
    officialService?.origin,
  );
  const occurrence = taskOccurrence(item);
  const active = useIsActiveTaskRow(rowState, display.resolveActive, occurrence);
  const picker = useTaskRowPicker(rowState, occurrence);
  const source = moves.sources.get(occurrence);
  const status = resolveTaskStatus(task.statusId, display.statusById);
  const { moveToEdge } = actions;
  const onMoveToEdge =
    moveToEdge && depth === 0
      ? (edge: ManualOrderEdge) => moveToEdge(task.id, edge, occurrence)
      : undefined;

  return (
    <TaskListRow
      href={href}
      task={task}
      hierarchy={{
        depth,
        parent:
          depth === 0 && task.parentTaskId !== null
            ? display.tasksById.get(task.parentTaskId)
            : undefined,
        expanded: item.expanded,
        onToggle: () => {
          rowState.select(occurrence);
          actions.toggleTask(task.id);
        },
        progress: display.progressByParent.get(task.id),
      }}
      {...shared}
      status={status}
      waitingOn={display.waitingByTask.get(task.id)}
      {...taskRowSigns(display.updates.get(task.id))}
      news={
        item.update && {
          text: taskNewsText(item.update.news, shared.memberNameById, status?.name),
          at: item.update.at,
          needsYou: item.update.waiting !== null,
        }
      }
      project={
        display.isProjectList || task.projectId === null
          ? undefined
          : display.projectsById.get(task.projectId)
      }
      selected={active}
      match={display.matchOf?.(task)}
      resultRef={rowState.resultRef}
      excludedLabelId={item.section?.label?.id}
      selection={
        selection.enabled
          ? {
              checked: selection.ids.has(task.id),
              visible: selection.selected.length > 0,
              toggle: (range) => selection.toggleRow(task.id, range, occurrence),
            }
          : undefined
      }
      activePicker={picker}
      onActivePickerChange={(kind) =>
        kind ? rowState.openPicker(occurrence, kind) : rowState.closePicker()
      }
      onSelectRow={() => rowState.select(occurrence)}
      onOpenTask={() => actions.onOpenTask(task)}
      onChangeStatus={(statusId) => actions.handleChangeStatus(task, statusId)}
      onChangePriority={(priority) => actions.handleChangePriority(task, priority)}
      onChangeAssignee={(accountId) => actions.handleChangeAssignee(task, accountId)}
      onChangeDueDate={(dueDate) => actions.handleChangeDueDate(task, dueDate)}
      onDeleteTask={() => actions.deleteTask(task)}
      onMoveToEdge={onMoveToEdge}
      moveFocusId={preview ? undefined : occurrence}
      movePreview={preview}
      moveGhost={!preview && view.movingIds.has(task.id)}
      onMoveKeyDown={
        !preview && source && shared.canMutate && depth === 0
          ? (event) =>
              moves.keyboard.onKeyDown(event, {
                occurrenceId: occurrence,
                taskId: task.id,
                cellId: source.column.id,
                name: task.identifier ?? task.title,
              })
          : undefined
      }
      onMoveBlur={
        moves.keyboard.lifted?.occurrenceId === occurrence ? moves.keyboard.cancel : undefined
      }
      moveMenu={
        !preview && source && move && shared.canMutate ? (
          <TaskMoveMenuItems
            task={task}
            column={source.column}
            columns={moves.columns}
            statuses={shared.statuses}
            memberNameById={shared.memberNameById}
            plan={(target) => moves.plan(occurrence, { columnId: target.id })}
            onMove={move.onBoardMove}
            onMoveToEdge={onMoveToEdge && ((_group, _id, edge) => onMoveToEdge(edge))}
          />
        ) : undefined
      }
    />
  );
}

function TaskListHeaderRow({
  item,
  columnId,
  sortedSource,
  view,
}: {
  readonly item: Exclude<VirtualListItem, TaskItem | DocumentItem>;
  readonly columnId: string | undefined;
  readonly sortedSource: boolean;
  readonly view: TaskListRowView;
}) {
  const { actions, selection, shared, move, moves, ordering } = view;
  const target = moves.placement?.columnId === columnId;
  return (
    <>
      <TaskListGroupHeader
        item={item}
        statuses={shared.statuses}
        onToggleClosed={actions.toggleClosedGroup}
        selection={
          selection.enabled && item.kind !== "updates-header"
            ? {
                ...selection.groupToggle(
                  item.kind === "project-header" ||
                    item.kind === "label-header" ||
                    item.kind === "property-header"
                    ? item.taskIds
                    : item.group.tasks.map(({ id }) => id),
                ),
                visible: selection.selected.length > 0,
              }
            : undefined
        }
      />
      {moves.dragId && (
        <ListGroupDragNote
          folded={item.kind === "closed-header"}
          target={target}
          result={
            target ? view.active : columnId ? moves.plan(moves.dragId, { columnId }) : undefined
          }
          sortedSource={sortedSource}
          ordering={ordering}
          onSwitchToManual={move?.onSwitchToManual}
        />
      )}
    </>
  );
}

/**
 * One positioned row. `memo` is deliberate: the canvas renders for every row that scrolls past, and React Compiler does not
 * cache elements made in a loop. Without it, 10,000 Tasks cost 24 ms of script for each row scrolled in a production
 * build; with it, under 3 ms.
 */
export const TaskListCanvasRow = memo(function TaskListCanvasRow({
  item,
  index,
  top,
  columnId,
  view,
}: {
  readonly item: VirtualListItem;
  readonly index: number;
  readonly top: number;
  readonly columnId: string | undefined;
  readonly view: TaskListRowView;
}) {
  const { move, moves, ordering, rowState, shared } = view;
  const id = item.kind === "task" ? taskOccurrence(item) : virtualItemKey(item, index);
  const sortedSource =
    ordering !== "manual" && columnId !== undefined && view.movingColumns.has(columnId);
  const refused =
    moves.dragId !== null &&
    columnId !== undefined &&
    !sortedSource &&
    !moves.plan(moves.dragId, { columnId }).allowed;
  const Place = move ? ListDragRow : ListRowPlace;
  return (
    <Place
      id={id}
      index={index}
      enabled={
        move !== undefined &&
        shared.canMutate &&
        item.kind === "task" &&
        item.depth === 0 &&
        moves.sources.has(id)
      }
      top={top}
      dimmed={refused}
      {...((item.kind === "task" || item.kind === "document") && {
        onPointerMove: () => rowState.pointerMoved(id),
        onMouseEnter: () => rowState.pointerEntered(id),
      })}
    >
      {item.kind === "task" ? (
        <TaskListItemRow item={item} view={view} />
      ) : item.kind === "document" ? (
        <DocumentUpdate item={item} view={view} />
      ) : (
        <TaskListHeaderRow
          item={item}
          columnId={columnId}
          sortedSource={sortedSource}
          view={view}
        />
      )}
    </Place>
  );
});

function DocumentUpdate({
  item,
  view,
}: {
  readonly item: DocumentItem;
  readonly view: TaskListRowView;
}) {
  const { document, update } = item;
  const { shared, rowState, display } = view;
  const { workspace } = useWorkspaceTasksSession();
  const active = useIsActiveTaskRow(rowState, display.resolveActive, update.id);
  const title = displayDocumentTitle(document.title);
  const news = {
    at: update.at,
    text: taskNewsText(update.news, shared.memberNameById, undefined),
    needsYou: update.waiting !== null,
  };
  return (
    <Link
      {...documentLink(workspace.address, document.id, update.firstCommentId ?? undefined)}
      aria-label={title + ", Document, " + news.text + (news.needsYou ? ", needs you" : "")}
      data-slot="document-update"
      onFocus={() => rowState.select(update.id)}
      className={cn(
        "flex h-9 items-center gap-2.5 rounded-row pr-3 pl-7 text-body text-fg no-underline outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
        active ? "bg-fill-selected" : "hover:bg-fill-hover",
      )}
    >
      <span aria-hidden="true" className="w-3.5 flex-none" />
      <TaskRowNumber widest={shared.widestNumber} />
      <DocumentIcon
        icon={document.icon}
        className="size-3.5 flex-none text-fg-muted"
        strokeWidth={1.5}
      />
      <span className="flex min-w-6 flex-1 items-center gap-1.5 overflow-hidden text-body-lg">
        <TaskRowTitle title={title} hasNews news={news} />
      </span>
      <TaskNewsTime news={news} now={shared.now} />
      <span aria-hidden="true" className={shared.canMutate ? "w-6 flex-none" : "w-5 flex-none"} />
      <TaskRowEnd news={news} now={shared.now} updatedAt={document.updatedAt} />
    </Link>
  );
}
