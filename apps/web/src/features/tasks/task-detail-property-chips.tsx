import {
  assigneeAccountId,
  TASK_PRIORITY_LABELS,
  classifyTaskDueDate,
  resolveTaskStatus,
} from "@sigo/tasks/contract";
import { Calendar as CalendarIcon, Hourglass } from "lucide-react";

import { cn } from "../../ui/index.ts";
import { TaskAgentProperty } from "./task-agent-property.tsx";
import { DetailProjectProperty, NARROW_CHIP_CLASS } from "./task-detail-properties-parts.tsx";
import type { DetailPickerKind, TaskDetailPropertiesProps } from "./task-detail-properties.tsx";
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

/** Narrow-viewport folded property chips row beneath the Task title. */
export function TaskDetailPropertyChips(props: TaskDetailPropertiesProps) {
  return (
    <>
      <PropertyChips {...props} />
      {props.relationFacts}
    </>
  );
}

function PropertyChips({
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
  relationFacts: _relationFacts,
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
  const dueShort = task.dueDate ? formatShortDueDate(task.dueDate) : null;
  const agent = task.work && (
    <li className="flex min-w-0">
      <TaskAgentProperty task={task} work={task.work} now={now} />
    </li>
  );

  const waitingChip = waiting && (
    <li className="inline-flex h-6.5 items-center gap-1.5 px-1 text-label text-fg-muted">
      <Hourglass aria-hidden="true" className="size-3.25" strokeWidth={1.5} />
      {waiting}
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
        {waitingChip}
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
      {waitingChip}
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
