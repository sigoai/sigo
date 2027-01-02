import { assigneeAccountId } from "@sigo/tasks/contract";
import {
  classifyTaskDueDate,
  shouldShowDueDateInRow,
  TASK_PRIORITY_LABELS,
  type SubTaskProgress,
  type TaskPriority,
  type TaskRow,
  type TaskStatusRow,
  type ManualOrderEdge,
} from "@sigo/tasks/contract";
import type { WorkspaceMember, WorkspaceProject } from "@sigo/workspaces/contract";
import { useLinkProps } from "@tanstack/react-router";
import { Calendar as CalendarIcon, ChevronRight } from "lucide-react";
import type { KeyboardEventHandler, ReactNode } from "react";

import { cn } from "../../ui/index.ts";
import { taskLink } from "../workspaces/workspaces-links.ts";
import { SubTaskProgressChip } from "./sub-task-progress-chip.tsx";
import { assigneeName } from "./task-detail-helpers.ts";
import { TaskDueBadge } from "./task-due-badge.tsx";
import {
  formatShortDueDate,
  TaskAssigneeAvatar,
  TaskPriorityIcon,
  TaskStatusGlyph,
} from "./task-glyphs.tsx";
import { TaskLabelControls, type WorkspaceTaskLabels } from "./task-label-controls.tsx";
import { LIST_ROW_ROOM } from "./task-list-items.ts";
import { TaskListRowMenu } from "./task-list-row-menu.tsx";
import type { ActiveRowPickerKind } from "./task-list-row-state.ts";
import { TaskNewsTime, TaskRowEnd, TaskRowTitle, type TaskRowNews } from "./task-news.tsx";
import { TaskParentTitle } from "./task-parent-title.tsx";
import {
  TaskDueDatePicker,
  TaskAssigneePicker,
  TaskPriorityPicker,
  TaskStatusPicker,
} from "./task-pickers.tsx";
import { TaskProjectChip } from "./task-project-picker.tsx";
import { TaskRowNumber } from "./task-row-number.tsx";
import { TaskSelectionCheckbox } from "./task-selection-checkbox.tsx";
import { TaskWaitingMark, waitingLabel } from "./task-waiting.tsx";
import { TaskWorkSummary } from "./task-work-summary.tsx";
import { formatTaskNumber } from "./use-task-detail-layout.ts";
import type { TaskSelectionToggle } from "./use-task-list-selection.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

// The button is larger than its glyph and reaches into the gaps beside it, so it moves nothing apart.
const GLYPH_BUTTON =
  "-mx-1.75 grid size-7 flex-none cursor-pointer place-items-center rounded-inner border-0 bg-transparent p-0 outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus";

export interface TaskListRowProps {
  readonly task: TaskRow;
  readonly workspaceKey: string;
  /** See `widestTaskNumber`. */
  readonly widestNumber: string;
  readonly hierarchy?: {
    readonly depth: number;
    readonly parent?: Pick<TaskRow, "title" | "identifier"> | undefined;
    readonly expanded?: boolean | undefined;
    readonly onToggle: () => void;
    readonly progress: SubTaskProgress | undefined;
  };
  readonly status: TaskStatusRow | undefined;
  /** The Tasks that hold this one now. */
  readonly waitingOn?: readonly TaskRow[] | undefined;
  /** This person has not read everything about it. */
  readonly hasNews?: boolean | undefined;
  /** Its result waits for this person. */
  readonly needsReview?: boolean | undefined;
  /** Says what is new, in place of what is known about the Task. */
  readonly news?: TaskRowNews | undefined;
  readonly statuses: readonly TaskStatusRow[];
  readonly members: readonly WorkspaceMember[];
  readonly project?: WorkspaceProject | undefined;
  readonly onOpenProject?: ((project: WorkspaceProject) => void) | undefined;
  readonly memberNameById: ReadonlyMap<string, string>;
  readonly selected: boolean;
  readonly selection?: (TaskSelectionToggle & { readonly visible: boolean }) | undefined;
  readonly canMutate: boolean;
  readonly activePicker: ActiveRowPickerKind | null;
  readonly labels?: WorkspaceTaskLabels;
  readonly excludedLabelId?: string | undefined;
  readonly onActivePickerChange: (picker: ActiveRowPickerKind | null) => void;
  readonly onSelectRow: () => void;
  readonly onOpenTask: () => void;
  readonly onChangeStatus: (statusId: string) => void;
  readonly onChangePriority: (priority: TaskPriority) => void;
  readonly onChangeAssignee: (accountId: string | null) => void;
  readonly onChangeDueDate: (dueDate: string | null) => void;
  readonly onDeleteTask: () => void;
  readonly onMoveToEdge?: ((edge: ManualOrderEdge) => void) | undefined;
  readonly moveMenu?: ReactNode;
  readonly moveFocusId?: string | undefined;
  readonly moveGhost?: boolean | undefined;
  readonly movePreview?: boolean | undefined;
  readonly onMoveKeyDown?: KeyboardEventHandler<HTMLAnchorElement> | undefined;
  readonly onMoveBlur?: (() => void) | undefined;
  /** Ends the row with the time of the last change. */
  readonly showLastChange?: boolean | undefined;
  readonly now: number;
}

export function TaskListRow({
  task,
  workspaceKey,
  widestNumber,
  hierarchy,
  status,
  waitingOn,
  hasNews = false,
  needsReview = false,
  news,
  statuses,
  members,
  project,
  onOpenProject,
  memberNameById,
  selected,
  selection,
  canMutate,
  activePicker,
  labels,
  excludedLabelId,
  onActivePickerChange,
  onSelectRow,
  onOpenTask,
  onChangeStatus,
  onChangePriority,
  onChangeAssignee,
  onChangeDueDate,
  onDeleteTask,
  onMoveToEdge,
  moveMenu,
  moveFocusId,
  moveGhost,
  movePreview,
  onMoveKeyDown,
  onMoveBlur,
  showLastChange = false,
  now,
}: TaskListRowProps) {
  const { workspace } = useWorkspaceTasksSession();
  const { href } = useLinkProps(taskLink(workspace.address, task.identifier ?? task.id));
  const isPendingNumber = task.number === null;
  const displayIdentifier = formatTaskNumber(task, workspaceKey);
  const identifierAria = isPendingNumber ? "Number pending" : displayIdentifier;
  const statusName = status?.name ?? "Todo";
  const priorityLabel = TASK_PRIORITY_LABELS[task.priority];
  const depth = hierarchy?.depth ?? 0;
  const indent = Math.min(depth, 3) * 6 + (selection ? 6 : 0);
  const parent = hierarchy?.parent;
  const prefix = parent ? `${parent.title} ` : "";
  const level = depth > 0 ? `, level ${String(depth + 1)}` : "";
  const rowAriaLabel = `${isPendingNumber ? "New Task, number pending" : displayIdentifier} ${prefix}${task.title}, ${statusName}, ${priorityLabel}${level}${waitingOn && !news ? `, ${waitingLabel(waitingOn)}` : ""}${news ? `, ${news.text}` : `${needsReview ? ", waits for your review" : ""}${hasNews ? ", has updates" : ""}`}`;

  const showDue = !news && shouldShowDueDateInRow(task.dueDate, now);
  const dueUrgency = classifyTaskDueDate(task.dueDate, now);
  const dueText = task.dueDate ? formatShortDueDate(task.dueDate) : "";

  const name = assigneeName(task.assignee, memberNameById);

  return (
    <div
      data-slot={movePreview ? undefined : "task-row"}
      data-drag-ghost={moveGhost ? "true" : undefined}
      data-task-id={task.id}
      data-depth={depth}
      data-selected={selected ? "true" : undefined}
      data-bulk-selected={selection?.checked === true ? "true" : undefined}
      onClickCapture={(event) => {
        if (
          !selection ||
          !event.shiftKey ||
          !(event.target instanceof Element) ||
          !event.currentTarget.contains(event.target) ||
          event.target.closest("button, [role=button], [role=checkbox]")
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        onSelectRow();
        selection.toggle(true);
      }}
      style={
        indent ? { paddingInlineStart: `calc(var(--spacing) * ${String(7 + indent)})` } : undefined
      }
      className={cn(
        "group relative flex h-9 items-center gap-2.5 rounded-row pr-3 pl-7 text-fg",
        movePreview
          ? "bg-surface-popover"
          : selected || selection?.checked === true
            ? "bg-fill-selected"
            : "hover:bg-fill-hover",
        moveGhost && "opacity-25",
      )}
    >
      {selection && (
        <TaskSelectionCheckbox
          label={`Select ${task.identifier ?? task.title}`}
          selection={selection}
          visible={selection.visible}
          onFocus={onSelectRow}
        />
      )}
      {hierarchy?.expanded !== undefined && (
        <button
          type="button"
          aria-label={`${hierarchy.expanded ? "Collapse" : "Expand"} ${task.title}`}
          aria-expanded={hierarchy.expanded}
          onClick={hierarchy.onToggle}
          className="absolute grid h-7 w-6 cursor-pointer place-items-center rounded-inner border-0 bg-transparent p-0 text-fg-subtle outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
          style={{ insetInlineStart: `calc(var(--spacing) * ${String(indent)})` }}
        >
          <ChevronRight
            aria-hidden="true"
            className={cn("size-3", hierarchy.expanded && "rotate-90")}
          />
        </button>
      )}
      {/* Priority */}
      {canMutate ? (
        <TaskPriorityPicker
          value={task.priority}
          open={activePicker === "priority"}
          onOpenChange={(open) => onActivePickerChange(open ? "priority" : null)}
          onChange={onChangePriority}
          trigger={
            <button
              type="button"
              aria-label={`Priority: ${priorityLabel}`}
              title={`Priority: ${priorityLabel}`}
              onClick={(event) => {
                event.stopPropagation();
                onSelectRow();
              }}
              className={GLYPH_BUTTON}
            >
              <TaskPriorityIcon priority={task.priority} withRole={false} />
            </button>
          }
        />
      ) : (
        <TaskPriorityIcon priority={task.priority} />
      )}

      {/* Identifier (or muted pending placeholder `PAY-...`) */}
      <TaskRowNumber widest={widestNumber} label={identifierAria} pending={isPendingNumber}>
        {displayIdentifier}
      </TaskRowNumber>

      {/* Status glyph */}
      {canMutate ? (
        <TaskStatusPicker
          value={task.statusId}
          statuses={statuses}
          open={activePicker === "status"}
          onOpenChange={(open) => onActivePickerChange(open ? "status" : null)}
          onChange={onChangeStatus}
          trigger={
            <button
              type="button"
              aria-label={`Status: ${statusName}`}
              title={`Status: ${statusName}`}
              onClick={(event) => {
                event.stopPropagation();
                onSelectRow();
              }}
              className={GLYPH_BUTTON}
            >
              <TaskStatusGlyph status={status} statuses={statuses} />
            </button>
          }
        />
      ) : (
        <TaskStatusGlyph status={status} statuses={statuses} />
      )}

      {/* Title (main click/keyboard target to open Task detail) */}
      <a
        data-task-move-focus={moveFocusId}
        aria-description={onMoveKeyDown ? "Press Space to move." : undefined}
        onKeyDown={onMoveKeyDown}
        onBlur={onMoveBlur}
        href={href}
        aria-label={rowAriaLabel}
        onFocus={onSelectRow}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onSelectRow();
          onOpenTask();
        }}
        className="flex min-h-6 min-w-6 flex-1 items-center gap-1.5 overflow-hidden text-body-lg text-fg no-underline outline-none focus-visible:underline"
      >
        {parent && (
          <>
            <TaskParentTitle
              parent={parent}
              className="max-w-[45%] min-w-7 shrink-[100000] text-body"
            />
            <ChevronRight aria-hidden="true" className="size-3 flex-none text-fg-subtle" />{" "}
          </>
        )}
        <TaskRowTitle title={task.title} hasNews={hasNews} needsReview={needsReview} news={news} />
      </a>

      {task.work && <TaskWorkSummary work={task.work} now={now} />}
      {!news && <TaskWaitingMark blockers={waitingOn} />}
      <SubTaskProgressChip
        progress={news ? undefined : hierarchy?.progress}
        statuses={statuses}
        appearance="plain"
        className={LIST_ROW_ROOM.subTasks}
        readOnly={!canMutate}
      />

      {/* The keyboard shortcut mounts a picker even when the row has no due date badge. */}
      {canMutate && (showDue || activePicker === "dueDate") ? (
        <TaskDueDatePicker
          value={task.dueDate}
          now={now}
          align="end"
          open={activePicker === "dueDate"}
          onOpenChange={(open) => onActivePickerChange(open ? "dueDate" : null)}
          onChange={onChangeDueDate}
          trigger={
            showDue ? (
              <button
                type="button"
                title="Due date"
                aria-label={`Due date: ${dueText}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onSelectRow();
                }}
                className={cn(
                  LIST_ROW_ROOM.dueDate,
                  "inline-flex h-5 flex-none cursor-pointer items-center gap-1 rounded-inner border-0 bg-transparent px-1 text-label outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus",
                  dueUrgency === "overdue" ? "text-status-attention" : "text-fg-muted",
                )}
              >
                <CalendarIcon aria-hidden="true" className="size-3" />
                <span>{dueText}</span>
              </button>
            ) : (
              // Hidden anchor so `Shift D` opens the popover anchored cleanly to the selected row.
              <span aria-hidden="true" className="size-0 flex-none" />
            )
          }
        />
      ) : canMutate ? (
        <span aria-hidden="true" className="size-0 flex-none" />
      ) : showDue ? (
        <TaskDueBadge text={dueText} overdue={dueUrgency === "overdue"} />
      ) : null}

      {!news && project && (
        <TaskProjectChip
          project={project}
          onOpen={onOpenProject}
          className={LIST_ROW_ROOM.project}
        />
      )}

      {!news && labels && (
        <TaskLabelControls
          task={task}
          labels={labels}
          mode="row"
          excludedLabelId={excludedLabelId}
          canMutate={canMutate}
          open={activePicker === "labels"}
          onOpenChange={(open) => onActivePickerChange(open ? "labels" : null)}
        />
      )}

      {news && <TaskNewsTime news={news} now={now} />}

      {/* Assignee avatar */}
      {canMutate ? (
        <TaskAssigneePicker
          tasks={[task]}
          value={assigneeAccountId(task.assignee)}
          members={members}
          align="end"
          open={activePicker === "assignee"}
          onOpenChange={(open) => onActivePickerChange(open ? "assignee" : null)}
          onChange={onChangeAssignee}
          trigger={
            <button
              type="button"
              aria-label={name ? `Assignee: ${name}` : "Unassigned"}
              title={name ? `Assignee: ${name}` : "Unassigned"}
              onClick={(event) => {
                event.stopPropagation();
                onSelectRow();
              }}
              className="grid size-6 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus"
            >
              <TaskAssigneeAvatar name={name} withRole={false} />
            </button>
          }
        />
      ) : (
        <TaskAssigneeAvatar name={name} />
      )}

      <TaskRowEnd updatedAt={showLastChange ? task.updatedAt : undefined} news={news} now={now} />

      {/* Row overflow menu for Delete Task (hidden for Guests) */}
      {canMutate && (
        <TaskListRowMenu
          identifier={displayIdentifier}
          onSelectRow={onSelectRow}
          onDeleteTask={onDeleteTask}
          moveMenu={moveMenu}
          onMoveToEdge={onMoveToEdge}
        />
      )}
    </div>
  );
}
