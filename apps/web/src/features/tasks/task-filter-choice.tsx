import { X } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  Popover,
  PopoverTrigger,
} from "../../ui/index.ts";
import { AssigneeOptions, type AssigneeFilterOptions } from "./task-assignee-picker.tsx";
import { TaskLabelFilterButton, type TaskLabelFilterOptions } from "./task-label-filter.tsx";
import { FILTER_CHIP_CLASS } from "./task-list-filters.ts";
import { TaskStatusFilterButton, type TaskStatusFilterOptions } from "./task-status-filter.tsx";

interface MenuChoice {
  /** Values in a submenu. */
  readonly kind: "menu";
  readonly name: string;
  readonly summary: string | undefined;
  readonly clear: () => void;
  readonly items: ReactNode;
}

interface AssigneeChoice {
  readonly kind: "assignee";
  readonly name: "Assignee";
  readonly summary: string;
  readonly clear: () => void;
  readonly picker: AssigneeFilterOptions;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

interface ToggleChoice {
  /** A condition without values: on or off. */
  readonly kind: "toggle";
  readonly name: string;
  readonly on: boolean;
  readonly onChange: (on: boolean) => void;
}

export type FilterChoice =
  | MenuChoice
  | AssigneeChoice
  | ToggleChoice
  | ({ readonly kind: "status"; readonly name: "Status" } & TaskStatusFilterOptions)
  | ({ readonly kind: "labels"; readonly name: "Labels" } & TaskLabelFilterOptions);

/** One filter in the Filter menu. */
export function FilterMenuItem({
  choice,
  onOpenPicker,
}: {
  readonly choice: FilterChoice;
  /** Called before a picker opens, which takes the focus from the menu. */
  readonly onOpenPicker: () => void;
}) {
  switch (choice.kind) {
    case "menu":
      return (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>{choice.name}</DropdownMenuSubTrigger>
          <DropdownMenuPortal>
            <DropdownMenuSubContent aria-label={`Filter by ${choice.name.toLowerCase()}`}>
              {choice.items}
            </DropdownMenuSubContent>
          </DropdownMenuPortal>
        </DropdownMenuSub>
      );
    case "toggle":
      return (
        <DropdownMenuItem
          role="menuitemcheckbox"
          aria-checked={choice.on}
          selected={choice.on}
          onSelect={() => choice.onChange(!choice.on)}
        >
          <span className="flex-1">{choice.name}</span>
        </DropdownMenuItem>
      );
    case "assignee":
    case "status":
    case "labels":
      return (
        <DropdownMenuItem
          onSelect={() => {
            onOpenPicker();
            choice.onOpenChange(true);
          }}
        >
          {choice.name}
        </DropdownMenuItem>
      );
  }
}

/** One filter in the second row: what it is set to and a way to clear it, or nothing while it is off. */
export function FilterChip({
  choice,
  restoreFocus,
}: {
  readonly choice: FilterChoice;
  readonly restoreFocus: () => boolean;
}) {
  switch (choice.kind) {
    case "menu":
      return choice.summary ? (
        <ChipFrame name={choice.name} onClear={choice.clear}>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <ValueTrigger name={choice.name} summary={choice.summary} />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              aria-label={`Filter by ${choice.name.toLowerCase()}`}
              className="w-56"
            >
              {choice.items}
            </DropdownMenuContent>
          </DropdownMenu>
        </ChipFrame>
      ) : null;
    case "assignee": {
      if (!choice.summary && !choice.open) return null;
      return (
        <ChipFrame name={choice.name} onClear={choice.summary ? choice.clear : undefined}>
          <Popover open={choice.open} onOpenChange={choice.onOpenChange}>
            <PopoverTrigger asChild>
              <ValueTrigger name={choice.name} summary={choice.summary} />
            </PopoverTrigger>
            {choice.open && (
              <AssigneeOptions {...choice.picker} align="start" restoreFocus={restoreFocus} />
            )}
          </Popover>
        </ChipFrame>
      );
    }
    case "toggle":
      return choice.on ? (
        <ChipFrame name={choice.name} onClear={() => choice.onChange(false)}>
          <span
            className={cn(
              FILTER_CHIP_CLASS,
              "cursor-default pr-1 font-medium whitespace-nowrap text-fg",
            )}
          >
            {choice.name}
          </span>
        </ChipFrame>
      ) : null;
    case "status":
      return <TaskStatusFilterButton options={choice} restoreFocus={restoreFocus} />;
    case "labels":
      return <TaskLabelFilterButton options={choice} restoreFocus={restoreFocus} />;
  }
}

function ValueTrigger({
  name,
  summary,
  ...props
}: ComponentProps<"button"> & { readonly name: string; readonly summary: string }) {
  const label = summary ? `${name} ${summary}` : name;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...props}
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
}

function ChipFrame({
  name,
  onClear,
  children,
}: {
  readonly name: string;
  /** Absent while nothing is picked yet. */
  readonly onClear: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  return (
    <div className={cn("flex min-w-0 items-center rounded-capsule", onClear && "bg-fill-selected")}>
      {children}
      {onClear && (
        <button
          type="button"
          aria-label={`Clear the ${name} filter`}
          onClick={onClear}
          className="mr-0.5 grid size-5.5 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-muted outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <X aria-hidden="true" className="size-2.5" />
        </button>
      )}
    </div>
  );
}
