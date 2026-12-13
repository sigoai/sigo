import { ChevronDown } from "lucide-react";
import * as React from "react";

import { cn } from "../lib/utils.ts";
import { resolveRowClassName } from "./data-table-shared.ts";
import type { DataTableProps } from "./data-table-types.ts";

// Required for Tailwind static scanning; do not concatenate class names dynamically.
const GRID_COLS: Record<number, string> = {
  1: "grid-cols-1",
  2: "grid-cols-2",
  3: "grid-cols-3",
  4: "grid-cols-4",
  5: "grid-cols-5",
  6: "grid-cols-6",
  7: "grid-cols-7",
  8: "grid-cols-8",
  9: "grid-cols-9",
  10: "grid-cols-10",
};
const COL_SPAN: Record<number, string> = {
  1: "col-span-1",
  2: "col-span-2",
  3: "col-span-3",
  4: "col-span-4",
  5: "col-span-5",
  6: "col-span-6",
  7: "col-span-7",
  8: "col-span-8",
  9: "col-span-9",
  10: "col-span-10",
};

/** Default number of regular columns shown in collapsed cards */
const DEFAULT_CARD_SUMMARY_COUNT = 3;

type CardsProps<T> = Pick<
  DataTableProps<T>,
  | "columns"
  | "data"
  | "getRowKey"
  | "emptyState"
  | "getRowProps"
  | "cardCollapse"
  | "cardFooter"
  | "rowClassName"
  | "className"
> & { cardColumns: NonNullable<DataTableProps<T>["cardColumns"]> };

/** Narrow-screen card list: one `<dl>` per row, normal columns as `label: value`, sticky columns promoted to card header row */
export function DataTableCards<T>({
  columns,
  data,
  getRowKey,
  emptyState,
  getRowProps,
  cardColumns,
  cardCollapse,
  cardFooter,
  rowClassName,
  className,
}: CardsProps<T>) {
  const stickyColumns = columns.filter((c) => c.sticky || c.cardHeader);
  const normalColumns = columns.filter((c) => !c.sticky && !c.cardHeader);
  const flagged = normalColumns.filter((c) => c.cardSummary);
  const summary = new Set(
    flagged.length > 0 ? flagged : normalColumns.slice(0, DEFAULT_CARD_SUMMARY_COUNT),
  );
  const single = cardColumns === 1;

  return (
    <div
      data-slot="data-table-cards"
      className={cn("divide-y divide-line text-body empty:hidden", className)}
    >
      {data.length === 0 && emptyState}
      {data.map((row, rowIndex) => {
        const rowKey = getRowKey(row, rowIndex);
        const expanded = cardCollapse ? cardCollapse.isExpanded(rowKey) : true;
        const rowProps = getRowProps?.(row, rowIndex);
        return (
          <dl
            key={rowKey}
            {...(rowProps as React.HTMLAttributes<HTMLDListElement>)}
            className={cn(
              "grid gap-x-1 py-3",
              GRID_COLS[cardColumns],
              resolveRowClassName(rowClassName, row, rowIndex),
              rowProps?.className,
            )}
          >
            {stickyColumns.length > 0 && (
              <div className={cn("mb-2 flex justify-between empty:hidden", COL_SPAN[cardColumns])}>
                {stickyColumns.map((col, i) => {
                  const cellProps = col.cellProps?.(row, rowIndex);
                  return (
                    <div key={col.id} className={i === 0 ? "text-left" : "text-right"}>
                      <dd {...cellProps}>{col.cell(row, rowIndex)}</dd>
                    </div>
                  );
                })}
              </div>
            )}
            {normalColumns.map((col) => {
              if (!expanded && !summary.has(col)) return null;
              const cellProps = col.cellProps?.(row, rowIndex);
              return (
                <div
                  key={col.id}
                  className={cn("py-1", single && "flex items-center justify-between")}
                >
                  <dt className="text-label text-fg-muted empty:hidden">
                    {col.mobileHeader ?? col.header}
                  </dt>
                  <dd {...cellProps}>{col.cell(row, rowIndex)}</dd>
                </div>
              );
            })}
            {cardCollapse && (
              <div className={cn("flex justify-center", COL_SPAN[cardColumns])}>
                <button
                  type="button"
                  className="flex min-h-6 min-w-6 items-center justify-center text-fg-muted hover:text-fg"
                  aria-expanded={expanded}
                  aria-label={expanded ? cardCollapse.collapseLabel : cardCollapse.expandLabel}
                  onClick={() => cardCollapse.onToggle(rowKey)}
                >
                  <ChevronDown
                    className={cn("size-4 transition-transform", expanded && "rotate-180")}
                  />
                </button>
              </div>
            )}
            {cardFooter && expanded && (
              <div className={cn("empty:hidden", COL_SPAN[cardColumns])}>
                {cardFooter(row, rowIndex)}
              </div>
            )}
          </dl>
        );
      })}
    </div>
  );
}
