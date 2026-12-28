import { ChevronsUpDown } from "lucide-react";
import type { ReactNode } from "react";

import { cn, DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../../ui/index.ts";

/** One answered question of New Bot: a press opens the other answers. */
export function NewBotRow({
  title,
  value,
  mark,
  slot,
  disabled,
  children,
}: {
  readonly title: string;
  readonly value: string | undefined;
  readonly mark?: ReactNode;
  readonly slot: string;
  readonly disabled?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-slot={slot}
          aria-label={`${title}: ${value ?? "nothing yet"}`}
          disabled={disabled}
          className="flex h-10 w-full cursor-pointer items-center gap-2 border-0 bg-transparent px-3 text-left text-body text-fg outline-none first:rounded-t-row last:rounded-b-row hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset disabled:cursor-default disabled:hover:bg-transparent data-[state=open]:bg-fill-hover [&+&]:border-t [&+&]:border-solid [&+&]:border-line-hair"
        >
          <span className="flex-1 text-fg-muted">{title}</span>
          {mark}
          <span className={cn("truncate", value === undefined ? "text-fg-subtle" : "font-medium")}>
            {value ?? "Choose…"}
          </span>
          <ChevronsUpDown aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-80">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
