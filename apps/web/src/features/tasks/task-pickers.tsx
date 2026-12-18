import {
  canBeTaskOwner,
  classifyTaskDueDate,
  formatUtcIsoDate,
  resolveTaskStatus,
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  type TaskPriority,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceMember } from "@sigo/workspaces/contract";
import { Calendar as CalendarIcon, Check, X } from "lucide-react";
import { useState, type ReactNode } from "react";

import {
  Calendar,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../../ui/index.ts";
import {
  formatShortDueDate,
  TaskOwnerAvatar,
  TaskPriorityIcon,
  TaskStatusGlyph,
} from "./task-glyphs.tsx";

// Reusable Task property pickers (Status, Priority, Owner, Due date) shared across NewTaskDialog,
// TaskListView inline/shortcut editing (SIGO-653), and TaskDetailView property sidebar (SIGO-654).
// All pickers enforce Decision 0124: Guests receive plain text with zero pickers or disabled controls,
// and TaskOwnerPicker strictly filters to Owner/Member roles (never lists Guests).

const MS_PER_DAY = 24 * 60 * 60 * 1000;

const CHIP_TRIGGER_CLASS =
  "inline-flex h-6.5 cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-transparent pr-2.5 pl-2 text-label text-fg ring-hairline ring-line-control outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus";

function parseLocalDate(isoDate: string | null): Date | undefined {
  if (!isoDate) return undefined;
  const parts = isoDate.split("-");
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return undefined;
  return new Date(year, month - 1, day);
}

function toLocalIsoDate(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export interface TaskStatusPickerProps {
  readonly value: string | undefined;
  readonly statuses: readonly TaskStatusRow[];
  readonly onChange: (statusId: string) => void;
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly readOnly?: boolean | undefined;
  readonly side?: "top" | "bottom" | undefined;
  readonly align?: "start" | "center" | "end" | undefined;
  readonly trigger?: ReactNode | undefined;
  readonly className?: string | undefined;
}

export function TaskStatusPicker({
  value,
  statuses,
  onChange,
  open,
  onOpenChange,
  readOnly = false,
  align = "start",
  side,
  trigger,
  className,
}: TaskStatusPickerProps) {
  const current =
    (value === undefined
      ? undefined
      : resolveTaskStatus(value, new Map(statuses.map((status) => [status.id, status])))) ??
    statuses[0];
  const label = current?.name ?? "Planned";

  if (readOnly) {
    return (
      <span className={cn("inline-flex items-center gap-1.5 text-label text-fg", className)}>
        <TaskStatusGlyph status={current} statuses={statuses} size="sm" />
        <span>{label}</span>
      </span>
    );
  }

  return (
    <DropdownMenu
      {...(open !== undefined && { open })}
      {...(onOpenChange !== undefined && { onOpenChange })}
    >
      <DropdownMenuTrigger asChild>
        {trigger ?? (
          <button
            type="button"
            aria-label={`Status: ${label}`}
            className={cn(CHIP_TRIGGER_CLASS, className)}
          >
            <TaskStatusGlyph status={current} statuses={statuses} size="sm" />
            <span>{label}</span>
          </button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent side={side} align={align} aria-label="Change status" className="w-52">
        {statuses.map((status) => {
          const selected = status.id === value;
          return (
            <DropdownMenuItem
              key={status.id}
              onSelect={() => onChange(status.id)}
              className="flex items-center gap-2"
            >
              <TaskStatusGlyph status={status} statuses={statuses} size="sm" />
              <span className="flex-1 truncate">{status.name}</span>
              {selected && <Check aria-hidden="true" className="size-3.5 text-accent" />}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export interface TaskPriorityPickerProps {
  readonly value: TaskPriority | undefined;
  readonly onChange: (priority: TaskPriority) => void;
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly readOnly?: boolean | undefined;
  readonly side?: "top" | "bottom" | undefined;
  readonly align?: "start" | "center" | "end" | undefined;
  readonly trigger?: ReactNode | undefined;
  readonly chipLabelWhenNone?: string | undefined;
  readonly className?: string | undefined;
}

export function TaskPriorityPicker({
  value,
  onChange,
  open,
  onOpenChange,
  readOnly = false,
  align = "start",
  side,
  trigger,
  chipLabelWhenNone = "Priority",
  className,
}: TaskPriorityPickerProps) {
  const displayLabel =
    value === undefined || value === "none" ? chipLabelWhenNone : TASK_PRIORITY_LABELS[value];

  if (readOnly) {
    return (
      <span className={cn("inline-flex items-center gap-1.5 text-label text-fg", className)}>
        <TaskPriorityIcon priority={value ?? "none"} size="sm" withRole={false} />
        <span>{TASK_PRIORITY_LABELS[value ?? "none"]}</span>
      </span>
    );
  }

  return (
    <DropdownMenu
      {...(open !== undefined && { open })}
      {...(onOpenChange !== undefined && { onOpenChange })}
    >
      <DropdownMenuTrigger asChild>
        {trigger ?? (
          <button
            type="button"
            aria-label={`Priority: ${displayLabel}`}
            className={cn(CHIP_TRIGGER_CLASS, className)}
          >
            <TaskPriorityIcon priority={value ?? "none"} size="sm" withRole={false} />
            <span>{displayLabel}</span>
          </button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent side={side} align={align} aria-label="Change priority" className="w-44">
        {TASK_PRIORITIES.map((priority) => {
          const selected = priority === value;
          return (
            <DropdownMenuItem
              key={priority}
              onSelect={() => onChange(priority)}
              className="flex items-center gap-2"
            >
              <TaskPriorityIcon priority={priority} size="sm" withRole={false} />
              <span className="flex-1">{TASK_PRIORITY_LABELS[priority]}</span>
              {selected && <Check aria-hidden="true" className="size-3.5 text-accent" />}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export interface TaskOwnerPickerProps {
  readonly labelKind?: "Owner" | "Lead";
  readonly value: string | null | undefined;
  readonly members: readonly WorkspaceMember[];
  readonly onChange: (ownerId: string | null) => void;
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly readOnly?: boolean | undefined;
  readonly side?: "top" | "bottom" | undefined;
  readonly align?: "start" | "center" | "end" | undefined;
  readonly trigger?: ReactNode | undefined;
  readonly className?: string | undefined;
}

export function TaskOwnerPicker({
  value,
  labelKind = "Owner",
  members,
  onChange,
  open,
  onOpenChange,
  readOnly = false,
  align = "start",
  side,
  trigger,
  className,
}: TaskOwnerPickerProps) {
  // Guests are never eligible Task owners (Decision 0124).
  const eligibleOwners = members.filter((member) => canBeTaskOwner(member.role));
  const selectedMember = value ? members.find((member) => member.accountId === value) : undefined;
  const label = selectedMember?.name ?? "Unassigned";

  if (readOnly) {
    return (
      <span className={cn("inline-flex items-center gap-1.5 text-label text-fg", className)}>
        <TaskOwnerAvatar name={selectedMember?.name} size="xs" withRole={false} />
        <span>{label}</span>
      </span>
    );
  }

  return (
    <DropdownMenu
      {...(open !== undefined && { open })}
      {...(onOpenChange !== undefined && { onOpenChange })}
    >
      <DropdownMenuTrigger asChild>
        {trigger ?? (
          <button type="button" className={cn(CHIP_TRIGGER_CLASS, className)}>
            <TaskOwnerAvatar name={selectedMember?.name} size="xs" withRole={false} />
            <span className="sr-only">{`${labelKind}: ${label}`}</span>
            <span aria-hidden="true" className="max-w-32 truncate">
              {label}
            </span>
          </button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side={side}
        align={align}
        aria-label={labelKind === "Lead" ? "Assign Project lead" : "Assign Task owner"}
        className="w-56"
      >
        <DropdownMenuItem onSelect={() => onChange(null)} className="flex items-center gap-2">
          <TaskOwnerAvatar name={null} size="xs" withRole={false} />
          <span className="flex-1 text-fg-muted">Unassigned</span>
          {value === null && <Check aria-hidden="true" className="size-3.5 text-accent" />}
        </DropdownMenuItem>
        {eligibleOwners.map((member) => {
          const selected = member.accountId === value;
          return (
            <DropdownMenuItem
              key={member.accountId}
              onSelect={() => onChange(member.accountId)}
              className="flex items-center gap-2"
            >
              <TaskOwnerAvatar name={member.name} size="xs" withRole={false} />
              <span className="flex-1 truncate">
                {member.name}
                {member.you ? " (you)" : ""}
              </span>
              {selected && <Check aria-hidden="true" className="size-3.5 text-accent" />}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export interface TaskDueDatePickerProps {
  readonly labelKind?: "Due date" | "Target date";
  readonly value: string | null;
  readonly onChange: (dueDate: string | null) => void;
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly readOnly?: boolean | undefined;
  readonly align?: "start" | "center" | "end" | undefined;
  readonly trigger?: ReactNode | undefined;
  readonly now?: number | undefined;
  readonly className?: string | undefined;
}

export function TaskDueDatePicker({
  value,
  labelKind = "Due date",
  onChange,
  open,
  onOpenChange,
  readOnly = false,
  align = "start",
  trigger,
  now,
  className,
}: TaskDueDatePickerProps) {
  const [fallbackNow] = useState(() => Date.now());
  const referenceNow = now ?? fallbackNow;
  const urgency = classifyTaskDueDate(value, referenceNow);
  const label = value ? formatShortDueDate(value) : labelKind;

  if (readOnly) {
    return (
      <span
        className={cn(
          "inline-flex items-center gap-1.5 text-label",
          urgency === "overdue" ? "text-status-attention" : "text-fg-muted",
          className,
        )}
      >
        <CalendarIcon aria-hidden="true" className="size-3" />
        <span>{value ? label : `No ${labelKind.toLowerCase()}`}</span>
      </span>
    );
  }

  const todayIso = formatUtcIsoDate(referenceNow);
  const tomorrowIso = formatUtcIsoDate(referenceNow + MS_PER_DAY);
  const nextWeekIso = formatUtcIsoDate(referenceNow + 7 * MS_PER_DAY);

  function selectDate(next: string | null) {
    onChange(next);
    onOpenChange?.(false);
  }

  return (
    <Popover
      {...(open !== undefined && { open })}
      {...(onOpenChange !== undefined && { onOpenChange })}
    >
      <PopoverTrigger asChild>
        {trigger ?? (
          <button
            type="button"
            aria-label={value ? `${labelKind}: ${label}` : labelKind}
            className={cn(
              CHIP_TRIGGER_CLASS,
              urgency === "overdue" && "text-status-attention",
              className,
            )}
          >
            <CalendarIcon aria-hidden="true" className="size-3 text-fg-subtle" />
            <span>{label}</span>
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent align={align} aria-label={labelKind} className="w-auto p-2">
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1 px-1 pt-1">
            <button
              type="button"
              onClick={() => selectDate(todayIso)}
              className="h-6 cursor-pointer rounded-capsule border-0 bg-fill-regular px-2 text-caption font-medium text-fg hover:bg-fill-strong"
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => selectDate(tomorrowIso)}
              className="h-6 cursor-pointer rounded-capsule border-0 bg-fill-regular px-2 text-caption font-medium text-fg hover:bg-fill-strong"
            >
              Tomorrow
            </button>
            <button
              type="button"
              onClick={() => selectDate(nextWeekIso)}
              className="h-6 cursor-pointer rounded-capsule border-0 bg-fill-regular px-2 text-caption font-medium text-fg hover:bg-fill-strong"
            >
              In 7 days
            </button>
            {value !== null && (
              <button
                type="button"
                onClick={() => selectDate(null)}
                className="ml-auto inline-flex h-6 cursor-pointer items-center gap-1 rounded-capsule border-0 bg-transparent px-2 text-caption text-fg-muted hover:bg-fill-regular hover:text-fg"
              >
                <X aria-hidden="true" className="size-3" />
                Clear
              </button>
            )}
          </div>
          <Calendar
            mode="single"
            selected={parseLocalDate(value)}
            onSelect={(day) => selectDate(day ? toLocalIsoDate(day) : null)}
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}
