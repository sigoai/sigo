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
import { TaskAgentProperty } from "./task-agent-property.tsx";
import { formatTaskDetailRelativeTime } from "./task-detail-helpers.ts";
import {
  DetailProjectProperty,
  DetailPropertyRow,
  DetailPropertyValue,
  WIDE_ROW_VALUE_CLASS,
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

// Task Detail Properties column (wide viewport) and folded chips row (narrow viewport)
// matching DeskTaskDetail (`planned`, `former-member`, `guest`, `width=narrow`; Decision 0066, 0072, 0124).

export type DetailPickerKind = "status" | "priority" | "assignee" | "dueDate" | "labels";

export interface TaskDetailPropertiesProps {
  readonly labelControls: ReactNode;
  readonly relationFacts: ReactNode;
  /** "Waiting on PAY-39", while a blocker holds the Task. */
  readonly waiting: string | null;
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
  relationFacts,
  waiting,
  ...projectProps
}: TaskDetailPropertiesProps) {
  const currentStatus =
    resolveTaskStatus(task.statusId, new Map(statuses.map((status) => [status.id, status]))) ??
    statuses[0];
  const statusLabel = currentStatus?.name ?? "Todo";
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
        {waiting && <p className="m-0 -mt-1 mb-1 pl-7.5 text-label text-fg-subtle">{waiting}</p>}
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
          <TaskAgentProperty task={task} work={task.work} now={now} detail />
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
      {relationFacts}
      <div className="mt-2 border-t border-line-hair pt-3 text-label leading-5 text-fg-subtle">
        <p className="m-0">Created {createdLabel}</p>
        <p className="m-0">Updated {updatedLabel}</p>
      </div>
    </aside>
  );
}
