import type { TaskStatusRow } from "@sigo/tasks/contract";
import { ChevronDown, X } from "lucide-react";
import { useRef } from "react";

import { cn, Popover, PopoverContent, PopoverTrigger, StatusPicker } from "../../ui/index.ts";
import { TaskStatusGlyph } from "./task-glyphs.tsx";
import { FILTER_CHIP_CLASS, summarizeTaskStatusFilter } from "./task-list-filters.ts";

export interface TaskStatusFilterOptions {
  readonly statuses: readonly TaskStatusRow[];
  readonly counts: ReadonlyMap<string, number>;
  readonly value: readonly string[] | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onChange: (statusIds: readonly string[] | undefined) => void;
  readonly onClear: () => void;
}

export function TaskStatusFilterButton({
  options,
  restoreFocus,
}: {
  readonly options: TaskStatusFilterOptions;
  readonly restoreFocus: () => boolean;
}) {
  const { statuses, counts, value, open, onOpenChange, onChange, onClear } = options;
  const inputRef = useRef<HTMLInputElement>(null);
  const summary = summarizeTaskStatusFilter(value, statuses);
  const active = summary.length > 0;
  if (!active && !open) return null;
  const title = active ? "Status " + summary.map((item) => item.name).join(", ") : "Status";

  return (
    <div
      className={cn(
        "min-w-0 items-center",
        active ? "flex rounded-capsule bg-fill-selected" : "flex flex-none",
      )}
    >
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={title}
            title={title}
            aria-haspopup="dialog"
            aria-expanded={open}
            className={cn(
              FILTER_CHIP_CLASS,
              "min-w-0 whitespace-nowrap",
              active
                ? "gap-1 bg-transparent pr-1 text-fg"
                : "bg-fill-regular text-fg-muted hover:bg-fill-hover",
            )}
          >
            <span className={active ? "text-fg-subtle" : undefined}>Status</span>
            {active ? (
              <span className="flex min-w-0 items-center gap-1.5 overflow-hidden">
                {summary.map((item, index) => (
                  <span
                    key={item.key}
                    className="inline-flex items-center gap-1.5 font-medium whitespace-nowrap"
                  >
                    <TaskStatusGlyph
                      status={item.glyphStatus}
                      statuses={statuses}
                      size="sm"
                      className="size-3"
                    />
                    <span>
                      {item.name}
                      {index < summary.length - 1 && (
                        <span className="font-normal text-fg-muted">,</span>
                      )}
                    </span>
                  </span>
                ))}
              </span>
            ) : (
              <ChevronDown aria-hidden="true" className="size-2.5 flex-none text-fg-subtle" />
            )}
          </button>
        </PopoverTrigger>
        <PopoverContent
          role="presentation"
          variant="bare"
          align="start"
          className="status-picker-host w-auto"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            inputRef.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            if (restoreFocus()) event.preventDefault();
          }}
        >
          {open && (
            <StatusPicker
              mode="filter"
              placeholder="Filter by status"
              statuses={statuses}
              selectedIds={value ?? []}
              counts={counts}
              onSelectedIdsChange={(statusIds) =>
                onChange(statusIds.length > 0 ? statusIds : undefined)
              }
              onEscape={() => onOpenChange(false)}
              inputRef={inputRef}
            />
          )}
        </PopoverContent>
      </Popover>
      {active && (
        <button
          type="button"
          aria-label="Clear the Status filter"
          onClick={onClear}
          className="mr-0.5 grid size-5.5 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-muted outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <X aria-hidden="true" className="size-2.5" />
        </button>
      )}
    </div>
  );
}
