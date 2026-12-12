import {
  TASK_PRIORITY_LABELS,
  classifyTaskDueDate,
  type TaskPriority,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceMember, WorkspaceProject } from "@sigo/workspaces/contract";
import { Calendar as CalendarIcon } from "lucide-react";

import { cn } from "../../ui/index.ts";
import { formatTaskDetailDate, formatTaskDetailRelativeTime } from "./task-detail-helpers.ts";
import {
  formatShortDueDate,
  TaskOwnerAvatar,
  TaskPriorityIcon,
  TaskStatusGlyph,
} from "./task-glyphs.tsx";
import {
  TaskDueDatePicker,
  TaskOwnerPicker,
  TaskPriorityPicker,
  TaskStatusPicker,
} from "./task-pickers.tsx";
import { TaskProjectLabel, TaskProjectPicker } from "./task-project-picker.tsx";

// Task Detail Properties column (wide viewport) and folded chips row (narrow viewport)
// matching DeskTaskDetail (`planned`, `owner-cleared`, `guest`, `width=narrow`; Decision 0066, 0072, 0124).

export type DetailPickerKind = "status" | "priority" | "owner" | "dueDate";

export interface TaskDetailPropertiesProps {
  readonly task: TaskRow;
  readonly statuses: readonly TaskStatusRow[];
  readonly members: readonly WorkspaceMember[];
  readonly canMutate: boolean;
  readonly now: number;
  readonly activePicker: DetailPickerKind | null;
  readonly onActivePickerChange: (picker: DetailPickerKind | null) => void;
  readonly onChangeStatus: (statusId: string) => void;
  readonly onChangePriority: (priority: TaskPriority) => void;
  readonly onChangeOwner: (ownerId: string | null) => void;
  readonly onChangeDueDate: (dueDate: string | null) => void;
  readonly projects: readonly WorkspaceProject[];
  readonly project: WorkspaceProject | undefined;
  readonly parentIdentifier: string | null;
  readonly onChangeProject: (projectId: string | null) => void;
  /** Optional creator display name fallback resolved from the `created` Activity event when departed. */
  readonly creatorFallbackName?: string | undefined;
}

const WIDE_ROW_TRIGGER_CLASS =
  "-ml-2 inline-flex min-h-7 max-w-full cursor-pointer items-center gap-2 rounded-row border-0 bg-transparent px-2 py-0.5 text-left text-body text-fg outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus";

const NARROW_CHIP_CLASS =
  "inline-flex h-6.5 max-w-70 cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-fill-regular pr-2.5 pl-2 text-label text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus";

function resolveCreatorLabel(
  task: TaskRow,
  members: readonly WorkspaceMember[],
  creatorFallbackName: string | undefined,
): string {
  const datePart = formatTaskDetailDate(task.createdAt);
  if (!task.createdBy) return datePart;
  const active = members.find((member) => member.accountId === task.createdBy);
  if (active) return `${datePart} by ${active.name}`;
  if (members.length > 0) {
    return creatorFallbackName
      ? `${datePart} by ${creatorFallbackName} (Former member)`
      : `${datePart} by Former member`;
  }
  return creatorFallbackName ? `${datePart} by ${creatorFallbackName}` : datePart;
}

function DetailProjectProperty({
  task,
  projects,
  project,
  parentIdentifier,
  canMutate,
  onChangeProject,
}: Pick<
  TaskDetailPropertiesProps,
  "task" | "projects" | "project" | "parentIdentifier" | "canMutate" | "onChangeProject"
>) {
  if (canMutate && task.parentTaskId === null) {
    return (
      <TaskProjectPicker
        projects={projects}
        projectId={project?.id ?? null}
        onChange={onChangeProject}
      />
    );
  }
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-x-2 text-label text-fg-muted">
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <TaskProjectLabel project={project} />
      </span>
      {task.parentTaskId !== null && (
        <span className="text-fg-subtle">Follows {parentIdentifier ?? "parent Task"}</span>
      )}
    </span>
  );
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
  onChangeOwner,
  onChangeDueDate,
  creatorFallbackName,
  ...projectProps
}: TaskDetailPropertiesProps) {
  const currentStatus = statuses.find((status) => status.id === task.statusId) ?? statuses[0];
  const statusLabel = currentStatus?.name ?? "Planned";
  const priorityLabel = TASK_PRIORITY_LABELS[task.priority];
  const ownerMember = task.ownerId
    ? members.find((member) => member.accountId === task.ownerId)
    : undefined;
  const ownerLabel = ownerMember?.name ?? "Unassigned";
  const dueUrgency = classifyTaskDueDate(task.dueDate, now);
  const dueLabel = task.dueDate ? formatShortDueDate(task.dueDate) : "None";
  const createdLabel = resolveCreatorLabel(task, members, creatorFallbackName);
  const updatedLabel = formatTaskDetailRelativeTime(task.updatedAt, now);

  const setOpen = (kind: DetailPickerKind) => (open: boolean) => {
    onActivePickerChange(open ? kind : activePicker === kind ? null : activePicker);
  };

  return (
    <aside
      aria-label="Properties"
      data-slot="task-detail-properties"
      className="flex w-74 flex-none flex-col pt-3 pr-6 pl-2"
    >
      {/* Status */}
      <div className="flex min-h-8 items-center gap-3 py-1">
        <span className="w-19 flex-none text-label leading-5 text-fg-subtle">Status</span>
        <span className="min-w-0 flex-1">
          <TaskStatusPicker
            value={task.statusId}
            statuses={statuses}
            readOnly={!canMutate}
            open={activePicker === "status"}
            onOpenChange={setOpen("status")}
            onChange={onChangeStatus}
            className="text-body"
            trigger={
              <button
                type="button"
                aria-label={`Status: ${statusLabel}`}
                className={WIDE_ROW_TRIGGER_CLASS}
              >
                <TaskStatusGlyph status={currentStatus} />
                <span className="truncate">{statusLabel}</span>
              </button>
            }
          />
        </span>
      </div>

      <div className="flex min-h-8 items-center gap-3 py-1">
        <span className="w-19 flex-none text-label leading-5 text-fg-subtle">Project</span>
        <span className="min-w-0 flex-1">
          <DetailProjectProperty task={task} canMutate={canMutate} {...projectProps} />
        </span>
      </div>

      {/* Priority */}
      <div className="flex min-h-8 items-center gap-3 py-1">
        <span className="w-19 flex-none text-label leading-5 text-fg-subtle">Priority</span>
        <span className="min-w-0 flex-1">
          <TaskPriorityPicker
            value={task.priority}
            readOnly={!canMutate}
            open={activePicker === "priority"}
            onOpenChange={setOpen("priority")}
            onChange={onChangePriority}
            className="text-body"
            trigger={
              <button
                type="button"
                aria-label={`Priority: ${priorityLabel}`}
                className={WIDE_ROW_TRIGGER_CLASS}
              >
                <TaskPriorityIcon priority={task.priority} withRole={false} />
                <span className={cn("truncate", task.priority === "none" && "text-fg-subtle")}>
                  {priorityLabel}
                </span>
              </button>
            }
          />
        </span>
      </div>

      {/* Owner */}
      <div className="flex min-h-8 items-center gap-3 py-1">
        <span className="w-19 flex-none text-label leading-5 text-fg-subtle">Owner</span>
        <span className="min-w-0 flex-1">
          <TaskOwnerPicker
            value={task.ownerId}
            members={members}
            readOnly={!canMutate}
            open={activePicker === "owner"}
            onOpenChange={setOpen("owner")}
            onChange={onChangeOwner}
            className={cn("text-body", !ownerMember && "text-fg-subtle")}
            trigger={
              <button
                type="button"
                aria-label={`Owner: ${ownerLabel}`}
                className={WIDE_ROW_TRIGGER_CLASS}
              >
                <TaskOwnerAvatar name={ownerMember?.name} size="sm" withRole={false} />
                <span className={cn("truncate", !ownerMember && "text-fg-subtle")}>
                  {ownerLabel}
                </span>
              </button>
            }
          />
        </span>
      </div>

      {/* Due date */}
      <div className="flex min-h-8 items-center gap-3 py-1">
        <span className="w-19 flex-none text-label leading-5 text-fg-subtle">Due date</span>
        <span className="min-w-0 flex-1">
          <TaskDueDatePicker
            value={task.dueDate}
            readOnly={!canMutate}
            open={activePicker === "dueDate"}
            onOpenChange={setOpen("dueDate")}
            onChange={onChangeDueDate}
            now={now}
            className="text-body"
            trigger={
              <button
                type="button"
                aria-label={`Due date: ${dueLabel}`}
                className={cn(
                  WIDE_ROW_TRIGGER_CLASS,
                  dueUrgency === "overdue" && "text-status-attention",
                )}
              >
                <CalendarIcon
                  aria-hidden="true"
                  className={cn(
                    "size-3.5 flex-none",
                    dueUrgency === "overdue" ? "text-status-attention" : "text-fg-muted",
                  )}
                  strokeWidth={1.5}
                />
                <span className={cn("truncate", !task.dueDate && "text-fg-subtle")}>
                  {dueLabel}
                </span>
              </button>
            }
          />
        </span>
      </div>

      {/* Created & Updated metadata */}
      <div className="mt-2 flex min-h-8 items-center gap-3 border-t border-line-hair pt-3 pb-1">
        <span className="w-19 flex-none text-label leading-5 text-fg-subtle">Created</span>
        <span className="min-w-0 flex-1 truncate text-body leading-5 text-fg">{createdLabel}</span>
      </div>
      <div className="flex min-h-8 items-center gap-3 py-1">
        <span className="w-19 flex-none text-label leading-5 text-fg-subtle">Updated</span>
        <span className="min-w-0 flex-1 truncate text-body leading-5 text-fg tabular-nums">
          {updatedLabel}
        </span>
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
  onChangeOwner,
  onChangeDueDate,
  creatorFallbackName: _creatorFallbackName,
  ...projectProps
}: TaskDetailPropertiesProps) {
  const currentStatus = statuses.find((status) => status.id === task.statusId) ?? statuses[0];
  const statusLabel = currentStatus?.name ?? "Planned";
  const priorityLabel = TASK_PRIORITY_LABELS[task.priority];
  const ownerMember = task.ownerId
    ? members.find((member) => member.accountId === task.ownerId)
    : undefined;
  const ownerLabel = ownerMember?.name ?? "Unassigned";
  const dueUrgency = classifyTaskDueDate(task.dueDate, now);
  const dueShort = task.dueDate ? formatShortDueDate(task.dueDate) : null;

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
          Owner: {ownerLabel}
        </li>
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
              <TaskStatusGlyph status={currentStatus} size="sm" />
              <span className="truncate">{statusLabel}</span>
            </button>
          }
        />
      </li>
      <li className="inline-flex items-center">
        <DetailProjectProperty task={task} canMutate {...projectProps} />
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
        <TaskOwnerPicker
          value={task.ownerId}
          members={members}
          open={activePicker === "owner"}
          onOpenChange={setOpen("owner")}
          onChange={onChangeOwner}
          trigger={
            <button type="button" aria-label={`Owner: ${ownerLabel}`} className={NARROW_CHIP_CLASS}>
              <TaskOwnerAvatar name={ownerMember?.name} size="xs" withRole={false} />
              <span className={cn("truncate", !ownerMember && "text-fg-subtle")}>{ownerLabel}</span>
            </button>
          }
        />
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
    </ul>
  );
}
