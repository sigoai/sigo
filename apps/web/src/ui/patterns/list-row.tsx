import { Slot } from "radix-ui";
import type * as React from "react";

import { cn } from "../lib/utils.ts";

/**
 * Container for list rows: bordered with `container` radius and 4px padding, yielding concentric 10 - 4 = 6px (`control`) row radius.
 * Used for "row as entry point" lists such as devices and terminal directories; no dividers between rows.
 */
function ListRowGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="list-row-group"
      className={cn("flex flex-col gap-0.5 rounded-card border border-line p-1", className)}
      {...props}
    />
  );
}

interface ListRowProps extends Omit<React.ComponentProps<"div">, "title"> {
  /** Leading icon / avatar (16px icon or 28px avatar recommended) */
  leading?: React.ReactNode;
  /** Primary text (`body` 500) */
  title: React.ReactNode;
  /** Secondary text (`label` muted) */
  description?: React.ReactNode;
  /** Trailing meta / chip */
  trailing?: React.ReactNode;
  /** Selected state: `--fill-strong` background + `aria-current` */
  selected?: boolean;
  /**
   * Merges row styling onto its single child (`<a>` / `<Link>` / `<button>`) so the whole row is clickable.
   * When true, pass only that empty element as children and supply all content via props.
   */
  asChild?: boolean;
}

/** List row: minimum height `--row-comfy`; `--fill-faint` on hover when clickable, `--fill-strong` when selected */
function ListRow({
  leading,
  title,
  description,
  trailing,
  selected = false,
  asChild = false,
  className,
  children,
  ...props
}: ListRowProps) {
  const Comp = asChild ? Slot.Root : "div";
  return (
    <Comp
      data-slot="list-row"
      data-selected={selected || undefined}
      aria-current={selected ? "true" : undefined}
      className={cn(
        "flex min-h-row-comfy items-center gap-3 rounded-row px-2.5 py-1.5 text-fg no-underline transition-colors outline-none",
        "focus-visible:ring-3 focus-visible:ring-line-focus/50 [a&]:hover:bg-fill-faint [button&]:hover:bg-fill-faint",
        "data-[selected]:bg-fill-strong data-[selected]:hover:bg-fill-strong",
        className,
      )}
      {...props}
    >
      {asChild && <Slot.Slottable>{children}</Slot.Slottable>}
      {leading && (
        <span data-slot="list-row-leading" className="flex shrink-0 items-center">
          {leading}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-body font-medium">{title}</span>
        {description && <span className="truncate text-label text-fg-muted">{description}</span>}
      </span>
      {trailing && (
        <span
          data-slot="list-row-trailing"
          className="flex shrink-0 items-center gap-2 font-mono text-label text-fg-muted"
        >
          {trailing}
        </span>
      )}
      {!asChild && children}
    </Comp>
  );
}

export { ListRow, ListRowGroup };
export type { ListRowProps };
