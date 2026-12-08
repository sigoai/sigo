import { ToggleGroup as ToggleGroupPrimitive } from "radix-ui";
import type * as React from "react";

import { cn } from "../lib/utils.ts";

interface FilterBarProps extends Omit<React.ComponentProps<"div">, "onChange"> {
  /** Current selected filter value (one item is always selected; clicking the active item does not clear it) */
  value: string;
  onValueChange: (value: string) => void;
  /** Accessible name for the filter group (e.g. "Environment filter") */
  "aria-label": string;
  /** Trailing slot: search input, view toggle */
  end?: React.ReactNode;
}

/**
 * Pill-shaped single-select filter bar: active = `--fill-strong`, hover = `--fill-faint`, optional search / view toggle on the right.
 * Placed inside PageHeader's `toolbar` or at the top of page content.
 */
function FilterBar({
  value,
  onValueChange,
  "aria-label": ariaLabel,
  end,
  className,
  children,
  ...props
}: FilterBarProps) {
  return (
    <div
      data-slot="filter-bar"
      className={cn("flex min-w-0 items-center gap-2", className)}
      {...props}
    >
      <ToggleGroupPrimitive.Root
        type="single"
        role="radiogroup"
        aria-label={ariaLabel}
        value={value}
        // Radix single-select emits "" when clicking the active item again; FilterBar always keeps one active, so ignore empty updates.
        onValueChange={(next) => {
          if (next) onValueChange(next);
        }}
        className="flex min-w-0 items-center gap-1 overflow-x-auto"
      >
        {children}
      </ToggleGroupPrimitive.Root>
      {end && (
        <div data-slot="filter-bar-end" className="ml-auto flex shrink-0 items-center gap-2">
          {end}
        </div>
      )}
    </div>
  );
}

function FilterBarItem({
  className,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Item>) {
  return (
    <ToggleGroupPrimitive.Item
      data-slot="filter-bar-item"
      className={cn(
        "inline-flex h-6.5 shrink-0 cursor-pointer items-center rounded-capsule px-2.5 text-body whitespace-nowrap text-fg-muted transition-colors outline-none",
        "hover:bg-fill-faint hover:text-fg focus-visible:ring-3 focus-visible:ring-line-focus/50",
        "data-[state=on]:bg-fill-strong data-[state=on]:font-medium data-[state=on]:text-fg data-[state=on]:hover:bg-fill-strong",
        "disabled:pointer-events-none disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export { FilterBar, FilterBarItem };
export type { FilterBarProps };
