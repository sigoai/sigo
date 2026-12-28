import { X } from "lucide-react";
import type { ReactNode } from "react";

import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  Popover,
  PopoverTrigger,
} from "../../ui/index.ts";
import { AssigneeOptions, type AssigneeFilterOptions } from "./task-assignee-picker.tsx";
import { FILTER_CHIP_CLASS } from "./task-list-filters.ts";

export interface FilterChoice {
  readonly name: string;
  readonly summary: string | undefined;
  readonly clear: () => void;
  readonly items?: ReactNode;
  readonly picker?: AssigneeFilterOptions;
}

export function TaskFilterButton({
  choice,
  open,
  onOpenChange,
  restoreFocus,
}: {
  readonly choice: FilterChoice;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly restoreFocus: () => boolean;
}) {
  const { name, summary, clear, items } = choice;
  if (!summary && !(choice.picker && open)) return null;
  const label = summary ? `${name} ${summary}` : name;
  const trigger = (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn(
        FILTER_CHIP_CLASS,
        "min-w-0 gap-1 whitespace-nowrap text-fg",
        summary ? "bg-transparent pr-1" : "bg-fill-regular",
      )}
    >
      <span className="text-fg-muted">{name}</span>
      <span className="truncate font-medium">{summary}</span>
    </button>
  );
  return (
    <div className={cn("flex min-w-0 items-center rounded-capsule", summary && "bg-fill-selected")}>
      {choice.picker ? (
        <Popover open={open} onOpenChange={onOpenChange}>
          <PopoverTrigger asChild>{trigger}</PopoverTrigger>
          {open && <AssigneeOptions {...choice.picker} align="start" restoreFocus={restoreFocus} />}
        </Popover>
      ) : (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            aria-label={`Filter by ${name.toLowerCase()}`}
            className="w-56"
          >
            {items}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {summary && (
        <button
          type="button"
          aria-label={`Clear the ${name} filter`}
          onClick={clear}
          className="mr-0.5 grid size-5.5 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-muted outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <X aria-hidden="true" className="size-2.5" />
        </button>
      )}
    </div>
  );
}
