import type { SubjectUpdate } from "@sigo/comments/contract";
import {
  classifyTaskDueDate,
  shouldShowDueDateInRow,
  type SubTaskProgress,
  type TaskMatch,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import { Calendar as CalendarIcon, ChevronRight } from "lucide-react";
import { useState, type KeyboardEventHandler, type ReactNode, type RefCallback } from "react";

import { cn } from "../../ui/index.ts";
import { SubTaskProgressChip } from "./sub-task-progress-chip.tsx";
import { FIND_RESULT_ID } from "./task-find-field.tsx";
import { FoundText } from "./task-find-mark.tsx";
import {
  formatShortDueDate,
  TaskAssigneeAvatar,
  TaskPriorityIcon,
  TaskStatusGlyph,
} from "./task-glyphs.tsx";
import { TaskLabelControls, type WorkspaceTaskLabels } from "./task-label-controls.tsx";
import { NeedsYouDot, REVIEW_WAITS, taskRowSigns } from "./task-news.tsx";
import { TaskParentTitle } from "./task-parent-title.tsx";
import { TaskStatusPicker } from "./task-pickers.tsx";
import { TaskWaitingMark, waitingLabel } from "./task-waiting.tsx";
import { TaskWorkSummary } from "./task-work-summary.tsx";
import type { TaskSelectionToggle } from "./use-task-list-selection.ts";

export function TaskKanbanCard({
  task,
  status,
  statuses,
  parent,
  progress,
  waitingOn,
  assigneeName,
  canMutate,
  now,
  onOpen,
  onChangeStatus,
  dragRef,
  occurrenceId,
  hideAssignee,
  ghost,
  labels,
  excludedLabelId,
  moveMenu,
  onMoveToEdge,
  selection,
  onMoveKeyDown,
  onMoveBlur,
  preview,
  update,
  match,
  active = false,
  resultRef,
}: {
  readonly task: TaskRow;
  readonly status: TaskStatusRow;
  readonly statuses: readonly TaskStatusRow[];
  readonly parent: TaskRow | undefined;
  readonly progress: SubTaskProgress | undefined;
  /** The Tasks that hold this one now. */
  readonly waitingOn?: readonly TaskRow[] | undefined;
  readonly assigneeName: string | null;
  readonly canMutate: boolean;
  readonly now: number;
  readonly onOpen: () => void;
  readonly onChangeStatus: (id: string) => void;
  readonly occurrenceId?: string | undefined;
  readonly hideAssignee?: boolean | undefined;
  readonly dragRef?: (element: HTMLElement | null) => void;
  readonly ghost?: boolean;
  readonly selection?: TaskSelectionToggle | undefined;
  readonly labels?: WorkspaceTaskLabels | undefined;
  readonly excludedLabelId?: string | undefined;
  readonly moveMenu?: ReactNode;
  readonly onMoveKeyDown?: KeyboardEventHandler<HTMLAnchorElement> | undefined;
  readonly onMoveBlur?: (() => void) | undefined;
  readonly preview?: boolean;
  /** Where `Find in view` matches the Task. */
  readonly match?: TaskMatch | null | undefined;
  /** The result that Return opens. */
  readonly active?: boolean | undefined;
  /** Hears when this card is that result and drawn. */
  readonly resultRef?: RefCallback<HTMLElement> | undefined;
  /** What this person has not read or done about it. */
  readonly update?: SubjectUpdate | undefined;
  readonly onMoveToEdge?:
    | ((edge: import("@sigo/tasks/contract").ManualOrderEdge) => void)
    | undefined;
}) {
  const due =
    task.dueDate && shouldShowDueDateInRow(task.dueDate, now)
      ? formatShortDueDate(task.dueDate)
      : null;
  const [labelsOpen, setLabelsOpen] = useState(false);
  const { hasNews, needsReview } = taskRowSigns(update);
  return (
    <article
      ref={dragRef}
      data-task-board-card={preview ? undefined : (occurrenceId ?? task.id)}
      data-task-id={preview ? undefined : task.id}
      data-bulk-selected={selection?.checked === true ? "true" : undefined}
      data-drag-ghost={ghost ? "true" : undefined}
      className={cn(
        "group/card ring-hairline relative flex flex-col gap-1.5 rounded-inner bg-surface-card p-2.5 text-fg ring-line-hair",
        canMutate && "cursor-grab",
        ghost && "opacity-25",
        selection?.checked === true && "ring-1 ring-accent",
        (preview || active) && "ring-2 ring-line-focus",
      )}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <TaskPriorityIcon priority={task.priority} size="sm" />
        <span className="flex-none text-label text-fg-subtle tabular-nums">
          {task.identifier && <FoundText text={task.identifier} ranges={match?.identifier} />}
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-1 text-label text-fg-subtle">
          {parent && (
            <>
              <ChevronRight aria-hidden="true" className="size-3 flex-none" />
              <TaskParentTitle parent={parent} />
            </>
          )}
        </span>
        {needsReview && <NeedsYouDot label={REVIEW_WAITS} />}
        {moveMenu}
        {canMutate && (
          <TaskStatusPicker
            value={task.statusId}
            statuses={statuses}
            onChange={onChangeStatus}
            trigger={
              <button
                type="button"
                aria-label={`Status: ${status.name}`}
                className="relative z-10 grid size-5 flex-none cursor-pointer place-items-center rounded-inner border-0 bg-transparent p-0 outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus"
              >
                <TaskStatusGlyph status={status} statuses={statuses} size="sm" />
              </button>
            }
          />
        )}
        {!hideAssignee && <TaskAssigneeAvatar name={assigneeName} size="sm" />}
      </div>
      <a
        id={active && !preview ? FIND_RESULT_ID : undefined}
        ref={active && !preview ? resultRef : undefined}
        data-task-move-focus={preview ? undefined : (occurrenceId ?? task.id)}
        draggable={false}
        href={`#${encodeURIComponent(task.identifier ?? task.id)}`}
        aria-label={`${task.identifier ? `${task.identifier} ` : ""}${task.title}${waitingOn ? `, ${waitingLabel(waitingOn)}` : ""}${needsReview ? ", waits for your review" : ""}${hasNews ? ", has updates" : ""}`}
        onClick={(event) => {
          event.preventDefault();
          if (selection && (event.shiftKey || event.metaKey || event.ctrlKey)) {
            selection.toggle(event.shiftKey);
            return;
          }
          onOpen();
        }}
        aria-keyshortcuts={
          selection ? (canMutate && labels ? "X L" : "X") : canMutate && labels ? "L" : undefined
        }
        aria-description={
          onMoveKeyDown
            ? selection?.checked === true
              ? "Selected. Press Space to move."
              : "Press Space to move."
            : selection?.checked === true
              ? "Selected"
              : undefined
        }
        onBlur={onMoveBlur}
        onKeyDown={(event) => {
          onMoveKeyDown?.(event);
          if (event.defaultPrevented) return;
          if (
            selection &&
            event.key.toLowerCase() === "x" &&
            !event.altKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            if (!event.repeat) selection.toggle(false);
            return;
          }
          if (
            onMoveToEdge &&
            event.altKey &&
            event.shiftKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            (event.key === "ArrowUp" || event.key === "ArrowDown")
          ) {
            event.preventDefault();
            onMoveToEdge(event.key === "ArrowUp" ? "top" : "bottom");
            return;
          }
          if (
            canMutate &&
            labels &&
            event.key.toLowerCase() === "l" &&
            !event.altKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            setLabelsOpen(true);
          }
        }}
        className={cn(
          "line-clamp-2 text-body text-fg no-underline outline-none before:absolute before:inset-0 before:rounded-inner before:content-[''] focus-visible:before:ring-2 focus-visible:before:ring-line-focus",
          hasNews ? "font-bold" : "font-medium",
        )}
      >
        <FoundText text={task.title} ranges={match?.title} />
      </a>
      {match?.description && (
        <span className="line-clamp-2 text-label text-fg-muted">
          <FoundText text={match.description.snippet} ranges={match.description.ranges} />
        </span>
      )}
      {task.work && <TaskWorkSummary work={task.work} now={now} />}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 empty:hidden">
        {labels && (
          <TaskLabelControls
            task={task}
            labels={labels}
            mode="card"
            canMutate={canMutate}
            excludedLabelId={excludedLabelId}
            matches={match?.labels}
            open={labelsOpen}
            onOpenChange={setLabelsOpen}
          />
        )}
        {due && (
          <span
            title="Due date"
            className={cn(
              "inline-flex items-center gap-1 text-label",
              classifyTaskDueDate(task.dueDate, now) === "overdue"
                ? "text-status-attention"
                : "text-fg-muted",
            )}
          >
            <CalendarIcon aria-hidden="true" className="size-3" />
            {due}
          </span>
        )}
        <TaskWaitingMark blockers={waitingOn} className="relative z-10" />
        <SubTaskProgressChip
          progress={progress}
          statuses={statuses}
          appearance="plain"
          readOnly={!canMutate}
          className="relative z-10"
        />
      </div>
    </article>
  );
}
