import {
  assigneeAccountId,
  TASK_PRIORITY_LABELS,
  classifyTaskDueDate,
  resolveTaskStatus,
  type TaskPriority,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceMember, WorkspaceProject } from "@sigo/workspaces/contract";
import { Calendar as CalendarIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../ui/index.ts";
import { formatTaskDetailRelativeTime } from "./task-detail-helpers.ts";
import {
  DetailProjectProperty,
  DetailPropertyRow,
  DetailPropertyValue,
  WIDE_ROW_VALUE_CLASS,
  NARROW_CHIP_CLASS,
  resolveCreatorLabel,
  WIDE_ROW_TRIGGER_CLASS,
} from "./task-detail-properties-parts.tsx";
import {
  formatShortDueDate,
  TaskAssigneeAvatar,
  TaskPriorityIcon,
  TaskStatusGlyph,
} from "./task-glyphs.tsx";
import {
  TaskDueDatePicker,
  TaskAssigneePicker,
  TaskPriorityPicker,
  TaskStatusPicker,
} from "./task-pickers.tsx";
import { TaskWorkSummary } from "./task-work-summary.tsx";

// Task Detail Properties column (wide viewport) and folded chips row (narrow viewport)
// matching DeskTaskDetail (`planned`, `former-member`, `guest`, `width=narrow`; Decision 0066, 0072, 0124).

export type DetailPickerKind = "status" | "priority" | "assignee" | "dueDate" | "labels";

export interface TaskDetailPropertiesProps {
  readonly labelControls: ReactNode;
  readonly task: TaskRow;
  readonly statuses: readonly TaskStatusRow[];
  readonly members: readonly WorkspaceMember[];
  readonly canMutate: boolean;
  readonly now: number;
  readonly activePicker: DetailPickerKind | null;
  readonly onActivePickerChange: (picker: DetailPickerKind | null) => void;
  readonly onChangeStatus: (statusId: string) => void;
  readonly onChangePriority: (priority: TaskPriority) => void;
  readonly onChangeAssignee: (accountId: string | null) => void;
  readonly onChangeDueDate: (dueDate: string | null) => void;
  readonly projects: readonly WorkspaceProject[];
  readonly project: WorkspaceProject | undefined;
  readonly parentIdentifier: string | null;
  readonly onChangeProject: (projectId: string | null) => void;
  /** Optional creator display name fallback resolved from the `created` Activity event when departed. */
  readonly creatorFallbackName?: string | undefined;
}

/** Right-hand Properties sidebar shown on wide viewports. */
export function TaskDetailPropertiesSidebar({
  task,
  statuses,
  members,
  canMutate,
  now,
  activePicker,
  onActivePickerChange,
  onChangeStatus,
  onChangePriority,
  onChangeAssignee,
  onChangeDueDate,
  creatorFallbackName,
  labelControls,
  ...projectProps
}: TaskDetailPropertiesProps) {
  const currentStatus =
    resolveTaskStatus(task.statusId, new Map(statuses.map((status) => [status.id, status]))) ??
    statuses[0];
  const statusLabel = currentStatus?.name ?? "Planned";
  const priorityLabel = TASK_PRIORITY_LABELS[task.priority];
  const assigneeMember = assigneeAccountId(task.assignee)
    ? members.find((member) => member.accountId === assigneeAccountId(task.assignee))
    : undefined;
  const assigneeLabel = assigneeMember?.name ?? "Unassigned";
  const dueUrgency = classifyTaskDueDate(task.dueDate, now);
  const dueLabel = task.dueDate ? formatShortDueDate(task.dueDate) : "None";
  const createdLabel = resolveCreatorLabel(task, members, creatorFallbackName);
  const updatedLabel = formatTaskDetailRelativeTime(task.updatedAt, now);

  const setOpen = (kind: DetailPickerKind) => (open: boolean) => {
    onActivePickerChange(open ? kind : activePicker === kind ? null : activePicker);
  };

  const statusValue = (
    <DetailPropertyValue glyph={<TaskStatusGlyph status={currentStatus} statuses={statuses} />}>
      {statusLabel}
    </DetailPropertyValue>
  );
  const priorityValue = (
    <DetailPropertyValue
      glyph={<TaskPriorityIcon priority={task.priority} withRole={false} />}
      subdued={task.priority === "none"}
    >
      {priorityLabel}
    </DetailPropertyValue>
  );
  const assigneeValue = (
    <DetailPropertyValue
      glyph={<TaskAssigneeAvatar name={assigneeMember?.name} size="xs" withRole={false} />}
      subdued={!assigneeMember}
    >
      {assigneeLabel}
    </DetailPropertyValue>
  );
  const dueValue = (
    <DetailPropertyValue
      glyph={<CalendarIcon className="size-3.5 text-fg-muted" strokeWidth={1.5} />}
      subdued={!task.dueDate}
    >
      {dueLabel}
    </DetailPropertyValue>
  );

  return (
    <aside
      aria-label="Properties"
      data-slot="task-detail-properties"
      className="flex w-74 flex-none flex-col pt-2.5 pr-5 pl-2"
    >
      <DetailPropertyRow label="Status">
        {canMutate ? (
          <TaskStatusPicker
            value={task.statusId}
            statuses={statuses}
            open={activePicker === "status"}
            onOpenChange={setOpen("status")}
            onChange={onChangeStatus}
            trigger={
              <button
                type="button"
                aria-label={`Status: ${statusLabel}`}
                className={WIDE_ROW_TRIGGER_CLASS}
              >
                {statusValue}
              </button>
            }
          />
        ) : (
          <span className={WIDE_ROW_VALUE_CLASS}>{statusValue}</span>
        )}
      </DetailPropertyRow>

      <DetailPropertyRow label="Priority">
        {canMutate ? (
          <TaskPriorityPicker
            value={task.priority}
            open={activePicker === "priority"}
            onOpenChange={setOpen("priority")}
            onChange={onChangePriority}
            trigger={
              <button
                type="button"
                aria-label={`Priority: ${priorityLabel}`}
                className={WIDE_ROW_TRIGGER_CLASS}
              >
                {priorityValue}
              </button>
            }
          />
        ) : (
          <span className={WIDE_ROW_VALUE_CLASS}>{priorityValue}</span>
        )}
      </DetailPropertyRow>

      <DetailPropertyRow label="Assignee">
        {canMutate ? (
          <TaskAssigneePicker
            value={assigneeAccountId(task.assignee)}
            members={members}
            open={activePicker === "assignee"}
            onOpenChange={setOpen("assignee")}
            onChange={onChangeAssignee}
            trigger={
              <button
                type="button"
                aria-label={`Assignee: ${assigneeLabel}`}
                className={WIDE_ROW_TRIGGER_CLASS}
              >
                {assigneeValue}
              </button>
            }
          />
        ) : (
          <span className={WIDE_ROW_VALUE_CLASS}>{assigneeValue}</span>
        )}
      </DetailPropertyRow>

      {task.work && (
        <DetailPropertyRow label="Agent">
          <TaskWorkSummary work={task.work} now={now} detail />
        </DetailPropertyRow>
      )}

      <DetailPropertyRow label="Project">
        <DetailProjectProperty task={task} canMutate={canMutate} {...projectProps} wide />
      </DetailPropertyRow>

      <DetailPropertyRow label="Due date">
        {canMutate ? (
          <TaskDueDatePicker
            value={task.dueDate}
            now={now}
            open={activePicker === "dueDate"}
            onOpenChange={setOpen("dueDate")}
            onChange={onChangeDueDate}
            trigger={
              <button
                type="button"
                aria-label={`Due date: ${dueLabel}`}
                className={cn(
                  WIDE_ROW_TRIGGER_CLASS,
                  dueUrgency === "overdue" && "text-status-attention",
                )}
              >
                {dueValue}
              </button>
            }
          />
        ) : (
          <span
            className={cn(
              WIDE_ROW_VALUE_CLASS,
              dueUrgency === "overdue" && "text-status-attention",
            )}
          >
            {dueValue}
          </span>
        )}
      </DetailPropertyRow>

      {labelControls}
      <div className="mt-2 border-t border-line-hair pt-3 text-label leading-5 text-fg-subtle">
        <p className="m-0">Created {createdLabel}</p>
        <p className="m-0">Updated {updatedLabel}</p>
      </div>
    </aside>
  );
}

/** Narrow-viewport folded property chips row beneath the Task title. */
export function TaskDetailPropertyChips({
  task,
  statuses,
  members,
  canMutate,
  now,
  activePicker,
  onActivePickerChange,
  onChangeStatus,
  onChangePriority,
  onChangeAssignee,
  onChangeDueDate,
  creatorFallbackName: _creatorFallbackName,
  labelControls,
  ...projectProps
}: TaskDetailPropertiesProps) {
  const currentStatus =
    resolveTaskStatus(task.statusId, new Map(statuses.map((status) => [status.id, status]))) ??
    statuses[0];
  const statusLabel = currentStatus?.name ?? "Planned";
  const priorityLabel = TASK_PRIORITY_LABELS[task.priority];
  const assigneeMember = assigneeAccountId(task.assignee)
    ? members.find((member) => member.accountId === assigneeAccountId(task.assignee))
    : undefined;
  const assigneeLabel = assigneeMember?.name ?? "Unassigned";
  const dueUrgency = classifyTaskDueDate(task.dueDate, now);
  const dueShort = task.dueDate ? formatShortDueDate(task.dueDate) : null;
  const agent = task.work && (
    <li className="flex min-w-0">
      <TaskWorkSummary work={task.work} now={now} />
    </li>
  );

  const setOpen = (kind: DetailPickerKind) => (open: boolean) => {
    onActivePickerChange(open ? kind : activePicker === kind ? null : activePicker);
  };

  if (!canMutate) {
    // Guest narrow view: plain text spans, zero chips/hover/disabled controls (DeskTaskDetail `guest`).
    return (
      <ul
        aria-label="Properties"
        data-slot="task-detail-property-chips"
        className="m-0 -mt-1 flex list-none flex-wrap gap-x-3 gap-y-1 p-0"
      >
        <li className="inline-flex h-6.5 items-center text-label text-fg-muted">
          Status: {statusLabel}
        </li>
        <li className="inline-flex items-center">
          <DetailProjectProperty task={task} canMutate={false} {...projectProps} />
        </li>
        <li className="inline-flex h-6.5 items-center text-label text-fg-muted">
          Priority: {priorityLabel}
        </li>
        <li className="inline-flex h-6.5 items-center text-label text-fg-muted">
          Assignee: {assigneeLabel}
        </li>
        {agent}
        {dueShort && (
          <li
            className={cn(
              "inline-flex h-6.5 items-center text-label",
              dueUrgency === "overdue" ? "text-status-attention" : "text-fg-muted",
            )}
          >
            Due {dueShort}
          </li>
        )}
        <li className="contents">{labelControls}</li>
      </ul>
    );
  }

  return (
    <ul
      aria-label="Properties"
      data-slot="task-detail-property-chips"
      className="m-0 -mt-1 flex list-none flex-wrap gap-1.5 p-0"
    >
      <li>
        <TaskStatusPicker
          value={task.statusId}
          statuses={statuses}
          open={activePicker === "status"}
          onOpenChange={setOpen("status")}
          onChange={onChangeStatus}
          trigger={
            <button
              type="button"
              aria-label={`Status: ${statusLabel}`}
              className={NARROW_CHIP_CLASS}
            >
              <TaskStatusGlyph status={currentStatus} statuses={statuses} size="sm" />
              <span className="truncate">{statusLabel}</span>
            </button>
          }
        />
      </li>
      <li>
        <TaskPriorityPicker
          value={task.priority}
          open={activePicker === "priority"}
          onOpenChange={setOpen("priority")}
          onChange={onChangePriority}
          trigger={
            <button
              type="button"
              aria-label={`Priority: ${priorityLabel}`}
              className={NARROW_CHIP_CLASS}
            >
              <TaskPriorityIcon priority={task.priority} size="sm" withRole={false} />
              <span className="truncate">{priorityLabel}</span>
            </button>
          }
        />
      </li>
      <li>
        <TaskAssigneePicker
          value={assigneeAccountId(task.assignee)}
          members={members}
          open={activePicker === "assignee"}
          onOpenChange={setOpen("assignee")}
          onChange={onChangeAssignee}
          trigger={
            <button
              type="button"
              aria-label={`Assignee: ${assigneeLabel}`}
              className={NARROW_CHIP_CLASS}
            >
              <TaskAssigneeAvatar name={assigneeMember?.name} size="xs" withRole={false} />
              <span className={cn("truncate", !assigneeMember && "text-fg-subtle")}>
                {assigneeLabel}
              </span>
            </button>
          }
        />
      </li>
      {agent}
      <li className="inline-flex items-center">
        <DetailProjectProperty task={task} canMutate {...projectProps} />
      </li>
      <li>
        <TaskDueDatePicker
          value={task.dueDate}
          open={activePicker === "dueDate"}
          onOpenChange={setOpen("dueDate")}
          onChange={onChangeDueDate}
          now={now}
          trigger={
            <button
              type="button"
              aria-label={dueShort ? `Due date: ${dueShort}` : "Due date"}
              className={cn(NARROW_CHIP_CLASS, dueUrgency === "overdue" && "text-status-attention")}
            >
              <CalendarIcon aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
              <span className={cn("truncate", !dueShort && "text-fg-subtle")}>
                {dueShort ? `Due ${dueShort}` : "Due date"}
              </span>
            </button>
          }
        />
      </li>
      <li className="contents">{labelControls}</li>
    </ul>
  );
}
