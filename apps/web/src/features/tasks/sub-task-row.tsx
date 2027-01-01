import { assigneeAccountId, memberAssignee } from "@sigo/tasks/contract";
import {
  TASK_PRIORITY_LABELS,
  classifyTaskDueDate,
  resolveTaskStatus,
  shouldShowDueDateInRow,
  type SubTaskProgress,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceMember } from "@sigo/workspaces/contract";
import { Calendar, ChevronDown, ChevronRight, GripVertical } from "lucide-react";

import { cn } from "../../ui/index.ts";
import { useReorderRow } from "../../ui/use-row-reordering.ts";
import { SubTaskProgressChip } from "./sub-task-progress-chip.tsx";
import {
  TaskAssigneeAvatar,
  TaskPriorityIcon,
  TaskStatusGlyph,
  formatShortDueDate,
} from "./task-glyphs.tsx";
import { NeedsYouDot, REVIEW_WAITS } from "./task-news.tsx";
import { TaskAssigneePicker, TaskPriorityPicker, TaskStatusPicker } from "./task-pickers.tsx";
import { resolvedTaskStatusId } from "./task-status-resolution.ts";
import { TaskWaitingMark } from "./task-waiting.tsx";
import type { SubTaskRowMove } from "./use-sub-task-moves.ts";

const propertyButton =
  "grid size-6 flex-none cursor-pointer place-items-center rounded-inner border-0 bg-transparent text-fg-muted outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus";

export function SubTaskRow({
  task,
  hasNews = false,
  needsReview = false,
  move,
  highlighted,
  statuses,
  members,
  progress,
  waitingOn,
  depth,
  canMutate,
  now,
  expanded,
  onToggle,
  onOpenTask,
  onUpdate,
}: {
  readonly task: TaskRow;
  /** This person has not read everything about it. */
  readonly hasNews?: boolean;
  /** Its result waits for this person. */
  readonly needsReview?: boolean;
  readonly move: SubTaskRowMove | undefined;
  readonly highlighted?: boolean | undefined;
  readonly statuses: readonly TaskStatusRow[];
  readonly members: readonly WorkspaceMember[];
  readonly progress: SubTaskProgress | undefined;
  /** The Tasks that hold this one now. */
  readonly waitingOn?: readonly TaskRow[] | undefined;
  readonly depth: number;
  readonly canMutate: boolean;
  readonly now: number;
  readonly expanded: boolean;
  readonly onToggle: (() => void) | undefined;
  readonly onOpenTask: (task: TaskRow) => void;
  readonly onUpdate: (
    task: TaskRow,
    patch: Partial<Pick<TaskRow, "statusId" | "priority" | "assignee">>,
    message: string,
  ) => void;
}) {
  const statusById = new Map(statuses.map((status) => [status.id, status]));
  const status = resolveTaskStatus(task.statusId, statusById);
  const name = members.find(
    ({ accountId }) => accountId === assigneeAccountId(task.assignee),
  )?.name;
  const identifier = task.identifier ?? "New";
  const taskRef = task.identifier ?? task.title;
  const statusLabel = status?.name ?? "Todo";
  const priorityLabel = TASK_PRIORITY_LABELS[task.priority];
  const assigneeLabel = name ?? "Unassigned";
  const Chevron = expanded ? ChevronDown : ChevronRight;
  const hasDueDate = task.dueDate !== null && shouldShowDueDateInRow(task.dueDate, now);
  const { ref: dragRef, handleRef, isDragSource } = useReorderRow(task.id, !move);

  return (
    <div
      ref={dragRef}
      role="group"
      aria-label={task.title}
      data-slot="sub-task-row"
      data-conversion-highlight={highlighted || undefined}
      data-dragging={isDragSource || move?.keyboardLifted || undefined}
      data-drop-position={move?.dropPosition}
      onKeyDown={move?.onKeyDown}
      className={cn(
        "relative flex min-h-8.5 min-w-0 items-center gap-1 rounded-inner text-body hover:bg-fill-faint sm:gap-2",
        isDragSource && "opacity-25",
        move?.keyboardLifted && "bg-fill-regular shadow-overlay",
        highlighted && "bg-fill-selected",
        depth === 1 && "pl-4",
        depth === 2 && "pl-8",
        depth >= 3 && "pl-12",
      )}
    >
      {(move?.dropPosition === "before" || move?.afterMarker) && (
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute right-2 left-7.5 z-10 h-0.5 rounded-capsule bg-accent",
            move.dropPosition === "before" ? "-top-0.25" : "-bottom-0.25",
          )}
        />
      )}
      {move && (
        <button
          type="button"
          aria-label={`Drag to reorder ${task.title}`}
          aria-keyshortcuts="Space ArrowUp ArrowDown Enter Escape"
          data-slot="sub-task-drag-handle"
          data-drag-handle
          ref={handleRef}
          onBlur={move.onBlur}
          className="grid h-6 w-3 shrink-0 cursor-grab place-items-center rounded-inner border-0 bg-transparent p-0 text-fg-subtle outline-none focus-visible:ring-2 focus-visible:ring-line-focus active:cursor-grabbing"
        >
          <GripVertical aria-hidden="true" className="pointer-events-none size-3" />
        </button>
      )}
      {onToggle ? (
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={`${expanded ? "Collapse" : "Expand"} ${task.title}`}
          onClick={onToggle}
          className={cn(propertyButton, "size-4")}
        >
          <Chevron aria-hidden="true" className="size-3" />
        </button>
      ) : (
        <span className="w-4 flex-none" aria-hidden="true" />
      )}
      {canMutate ? (
        <TaskStatusPicker
          value={task.statusId}
          statuses={statuses}
          onChange={(statusId) => {
            const targetStatus = resolveTaskStatus(statusId, statusById);
            const targetStatusId = targetStatus?.id ?? statusId;
            if (resolvedTaskStatusId(task.statusId, statusById) === targetStatusId) return;
            onUpdate(
              task,
              { statusId: targetStatusId },
              `${taskRef} moved to ${targetStatus?.name ?? statusId}`,
            );
          }}
          trigger={
            <button
              type="button"
              aria-label={`Status: ${statusLabel}`}
              title={statusLabel}
              className={propertyButton}
            >
              <TaskStatusGlyph status={status} statuses={statuses} />
            </button>
          }
        />
      ) : (
        <span
          className="grid size-6 flex-none place-items-center"
          role="img"
          aria-label={statusLabel}
          title={statusLabel}
        >
          <TaskStatusGlyph status={status} statuses={statuses} />
        </span>
      )}
      <span className="flex-none text-fg-subtle tabular-nums">{identifier}</span>
      <button
        type="button"
        data-sub-task-title
        onBlur={move?.onBlur}
        onClick={() => onOpenTask(task)}
        aria-keyshortcuts={
          move ? "Alt+ArrowUp Alt+ArrowDown Space ArrowUp ArrowDown Enter Escape" : undefined
        }
        className={cn(
          "min-w-0 flex-1 cursor-pointer truncate rounded-inner border-0 bg-transparent p-0 text-left text-body outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
          status?.category === "completed" || status?.category === "canceled"
            ? "text-fg-muted"
            : "text-fg",
          hasNews && "font-semibold",
        )}
        title={task.title}
      >
        {task.title}
      </button>
      {needsReview && <NeedsYouDot label={REVIEW_WAITS} />}
      <TaskWaitingMark blockers={waitingOn} />
      <SubTaskProgressChip progress={progress} statuses={statuses} />
      {hasDueDate && task.dueDate !== null && (
        <span
          title="Due date"
          className={cn(
            "inline-flex h-5 flex-none items-center gap-1 rounded-capsule px-1.5 text-label ring-1 ring-line-hair",
            classifyTaskDueDate(task.dueDate, now) === "overdue"
              ? "text-status-attention"
              : "text-fg-muted",
          )}
        >
          <Calendar aria-hidden="true" className="size-3" />
          {formatShortDueDate(task.dueDate)}
        </span>
      )}
      {canMutate ? (
        <>
          <TaskPriorityPicker
            value={task.priority}
            align="end"
            onChange={(priority) => {
              if (priority === task.priority) return;
              onUpdate(
                task,
                { priority },
                `${taskRef} priority set to ${TASK_PRIORITY_LABELS[priority]}`,
              );
            }}
            trigger={
              <button
                type="button"
                aria-label={`Priority: ${priorityLabel}`}
                title={priorityLabel}
                className={propertyButton}
              >
                <TaskPriorityIcon priority={task.priority} withRole={false} />
              </button>
            }
          />
          <TaskAssigneePicker
            tasks={[task]}
            value={assigneeAccountId(task.assignee)}
            align="end"
            members={members}
            onChange={(accountId) => {
              if (accountId === assigneeAccountId(task.assignee)) return;
              const label = members.find((member) => member.accountId === accountId)?.name;
              onUpdate(
                task,
                { assignee: memberAssignee(accountId) },
                label ? `${taskRef} assigned to ${label}` : `${taskRef} unassigned`,
              );
            }}
            trigger={
              <button
                type="button"
                aria-label={`Assignee: ${assigneeLabel}`}
                title={assigneeLabel}
                className={propertyButton}
              >
                <TaskAssigneeAvatar name={name} size="sm" withRole={false} />
              </button>
            }
          />
        </>
      ) : (
        <>
          <TaskPriorityIcon priority={task.priority} />
          <TaskAssigneeAvatar name={name} size="sm" />
        </>
      )}
    </div>
  );
}
