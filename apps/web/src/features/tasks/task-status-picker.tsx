import { resolveTaskStatus, type TaskStatusRow } from "@sigo/tasks/contract";
import { useRef, useState, type ReactNode } from "react";

import { cn, Popover, PopoverContent, PopoverTrigger, StatusPicker } from "../../ui/index.ts";
import { TaskStatusGlyph } from "./task-glyphs.tsx";
import { CHIP_TRIGGER_CLASS } from "./task-picker-styles.ts";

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
  readonly onManageStatuses?: (() => void) | undefined;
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
  onManageStatuses,
}: TaskStatusPickerProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const isOpen = open ?? internalOpen;
  const resolvedCurrent =
    value === undefined
      ? undefined
      : resolveTaskStatus(value, new Map(statuses.map((status) => [status.id, status])));
  const current = resolvedCurrent ?? statuses[0];
  const label = current?.name ?? "Planned";

  function setOpen(nextOpen: boolean) {
    if (open === undefined) setInternalOpen(nextOpen);
    onOpenChange?.(nextOpen);
  }

  if (readOnly) {
    return (
      <span className={cn("inline-flex items-center gap-1.5 text-label text-fg", className)}>
        <TaskStatusGlyph status={current} statuses={statuses} size="sm" />
        <span>{label}</span>
      </span>
    );
  }

  return (
    <Popover open={isOpen} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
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
      </PopoverTrigger>
      <PopoverContent
        role="presentation"
        side={side}
        align={align}
        variant="bare"
        className="status-picker-host"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          inputRef.current?.focus();
        }}
      >
        {isOpen && (
          <StatusPicker
            mode="menu"
            statuses={statuses}
            currentId={resolvedCurrent?.id}
            onSelect={(status) => {
              onChange(status.id);
              setOpen(false);
            }}
            onEscape={() => setOpen(false)}
            {...(onManageStatuses !== undefined && { onManageStatuses })}
            inputRef={inputRef}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}
