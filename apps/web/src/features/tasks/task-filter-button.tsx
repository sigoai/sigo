import { X } from "lucide-react";
import type { ReactNode } from "react";

import { cn, DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../../ui/index.ts";
import { FILTER_CHIP_CLASS } from "./task-list-filters.ts";

export interface FilterChoice {
  readonly name: string;
  readonly summary: string | undefined;
  readonly clear: () => void;
  readonly items: ReactNode;
}

export function TaskFilterButton({ choice }: { readonly choice: FilterChoice }) {
  const { name, summary, clear, items } = choice;
  if (!summary) return null;
  const label = `${name} ${summary}`;
  return (
    <div className="flex min-w-0 items-center rounded-capsule bg-fill-selected">
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={label}
            title={label}
            className={cn(
              FILTER_CHIP_CLASS,
              "min-w-0 gap-1 bg-transparent pr-1 whitespace-nowrap text-fg",
            )}
          >
            <span className="text-fg-muted">{name}</span>
            <span className="truncate font-medium">{summary}</span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          aria-label={`Filter by ${name.toLowerCase()}`}
          className="w-56"
        >
          {items}
        </DropdownMenuContent>
      </DropdownMenu>
      <button
        type="button"
        aria-label={`Clear the ${name} filter`}
        onClick={clear}
        className="mr-0.5 grid size-5.5 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-muted outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        <X aria-hidden="true" className="size-2.5" />
      </button>
    </div>
  );
}
