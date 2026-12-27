import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import * as React from "react";

import { useIsMobile } from "../hooks/use-mobile.ts";
import { useRem, useRemeasureOnRem } from "../hooks/use-rem.ts";
import { cn } from "../lib/utils.ts";
import { DataTableCards } from "./data-table-cards.tsx";
import { resolveRowClassName } from "./data-table-shared.ts";
import type { DataTableProps, DataTableSortButtonProps } from "./data-table-types.ts";

/** `row` and `row-dense` in rem, until a row is measured. */
const ROW_REM = { default: 2.25, dense: 1.75 } as const;

const INSET = {
  panel: "[&_tr>*:first-child]:pl-panel-p [&_tr>*:last-child]:pr-panel-p",
  page: "[&_tr>*:first-child]:pl-page-x [&_tr>*:last-child]:pr-page-x",
} as const;

/**
 * Sticky columns: `<th>` pinned at start / end with an opaque background; row hover overlays only background-image
 * (`--fill-faint` is semi-transparent, so the base background must stay opaque to prevent horizontally scrolled content from bleeding through).
 */
const PIN_COLS =
  "[&_tr_th]:sticky [&_tr_th]:z-1 [&_tr_th]:bg-inherit [&_tbody_tr_th]:bg-surface-card [&_tr_th:first-child]:left-0 [&_tr_th:last-child]:right-0 [@media(hover:hover)]:hover:[&_tbody_tr:hover_th]:bg-[linear-gradient(var(--fill-faint),var(--fill-faint))]";

/** `aria-sort` for sortable columns: host owns `{ key, direction }`; non-active columns are always `none`. */
export function dataTableAriaSort<K extends string>(
  sort: { readonly key: K; readonly direction: "asc" | "desc" },
  key: K,
): "ascending" | "descending" | "none" {
  if (sort.key !== key) return "none";
  return sort.direction === "asc" ? "ascending" : "descending";
}

/**
 * Sortable header button: placed in a column's `header`, with `aria-sort` set via `headerProps`.
 * The host owns sort state; this handles appearance (`caption` muted, foreground when active) and direction icon (`data-sort-direction`).
 */
function DataTableSortButton({
  direction,
  align = "start",
  className,
  children,
  ...props
}: DataTableSortButtonProps) {
  const Icon = direction === "asc" ? ArrowUp : direction === "desc" ? ArrowDown : ArrowUpDown;
  return (
    <button
      type="button"
      data-slot="data-table-sort-button"
      className={cn(
        "inline-flex cursor-pointer items-center gap-0.5 rounded-capsule outline-none hover:text-fg focus-visible:ring-3 focus-visible:ring-line-focus/50",
        align === "end" && "justify-end",
        direction === null ? "text-fg-muted" : "text-fg",
        className,
      )}
      {...props}
    >
      {children}
      <Icon
        aria-hidden="true"
        data-sort-direction={direction ?? "none"}
        className={cn("size-3", direction === null && "opacity-50")}
      />
    </button>
  );
}

function assignRef<E>(ref: React.Ref<E> | undefined, node: E | null) {
  if (typeof ref === "function") ref(node);
  else if (ref) ref.current = node;
}

/**
 * Unified data table styling: `caption` muted headers, `--row` / `--row-dense` row heights, `--line-hair` dividers,
 * `--fill-faint` hover, and right-aligned `font-mono` numeric columns.
 *
 * A single implementation covers desktop tables, narrow-screen cards (with collapse), sticky columns, and row virtualization;
 * sorting is wired by the host via `headerProps`.
 */
function DataTable<T>({
  columns,
  data,
  getRowKey,
  density = "default",
  inset = "panel",
  stickyHeader = false,
  emptyState,
  getRowProps,
  layout = "auto",
  cardColumns = 1,
  cardCollapse,
  cardFooter,
  footer,
  containerClassName,
  containerRef,
  rowClassName,
  headerRowClassName,
  virtualize,
  className,
  ...props
}: DataTableProps<T>) {
  const isMobile = useIsMobile();
  const isCard = layout === "card" || (layout === "auto" && isMobile);

  if (isCard) {
    return (
      <div ref={containerRef} className={containerClassName}>
        <DataTableCards
          columns={columns}
          data={data}
          getRowKey={getRowKey}
          emptyState={emptyState}
          getRowProps={getRowProps}
          cardColumns={cardColumns}
          cardCollapse={cardCollapse}
          cardFooter={cardFooter}
          rowClassName={rowClassName}
          className={className}
        />
        {footer}
      </div>
    );
  }

  return (
    <DataTableGrid
      columns={columns}
      data={data}
      getRowKey={getRowKey}
      density={density}
      inset={inset}
      stickyHeader={stickyHeader}
      emptyState={emptyState}
      getRowProps={getRowProps}
      footer={footer}
      containerClassName={containerClassName}
      containerRef={containerRef}
      rowClassName={rowClassName}
      headerRowClassName={headerRowClassName}
      virtualize={virtualize}
      className={className}
      {...props}
    />
  );
}

type GridProps<T> = Omit<
  DataTableProps<T>,
  "layout" | "cardColumns" | "cardCollapse" | "cardFooter"
>;

function DataTableGrid<T>({
  columns,
  data,
  getRowKey,
  density = "default",
  inset = "panel",
  stickyHeader = false,
  emptyState,
  getRowProps,
  footer,
  containerClassName,
  containerRef,
  rowClassName,
  headerRowClassName,
  virtualize,
  className,
  ...props
}: GridProps<T>) {
  const dense = density === "dense";
  const rem = useRem();
  const hasSticky = columns.some((col) => col.sticky);
  const parentRef = React.useRef<HTMLDivElement | null>(null);
  function setContainerRef(node: HTMLDivElement | null) {
    parentRef.current = node;
    assignRef(containerRef, node);
  }

  const virtualOptions = virtualize === undefined || virtualize === true ? {} : virtualize;
  const virtualized = virtualize !== undefined;
  // TanStack Virtual returns functions that are unsafe to memoize; this component does not pass them to memoized children.
  // eslint-disable-next-line react-hooks-js/incompatible-library -- see above
  const virtualizer = useVirtualizer({
    count: virtualized ? data.length : 0,
    getScrollElement: () => parentRef.current,
    estimateSize: () => (dense ? ROW_REM.dense : ROW_REM.default) * rem,
    overscan: virtualOptions.overscan ?? 5,
  });
  useRemeasureOnRem(virtualizer, rem);
  const resetKey = virtualOptions.resetKey;
  React.useEffect(() => {
    if (!virtualized) return;
    if (parentRef.current) parentRef.current.scrollTop = 0;
  }, [virtualized, resetKey]);

  const virtualRows = virtualized ? virtualizer.getVirtualItems() : [];
  const firstVirtual = virtualRows[0];
  const lastVirtual = virtualRows[virtualRows.length - 1];
  const paddingTop = firstVirtual ? firstVirtual.start : 0;
  const paddingBottom =
    firstVirtual && lastVirtual ? virtualizer.getTotalSize() - lastVirtual.end : 0;

  const renderRow = (row: T, rowIndex: number, measure?: (el: Element | null) => void) => {
    const rowProps = getRowProps?.(row, rowIndex) as React.ComponentProps<"tr"> | undefined;
    return (
      <tr
        key={getRowKey(row, rowIndex)}
        {...rowProps}
        {...(measure ? { ref: measure, "data-index": rowIndex } : {})}
        className={cn(
          dense ? "h-row-dense" : "h-row",
          "border-b border-line-hair transition-colors last:border-b-0 [@media(hover:hover)]:hover:bg-fill-faint",
          resolveRowClassName(rowClassName, row, rowIndex),
          rowProps?.className,
        )}
      >
        {columns.map((col) => {
          const cellProps = col.cellProps?.(row, rowIndex);
          const Tag = hasSticky && col.sticky ? "th" : "td";
          return (
            <Tag
              key={col.id}
              {...cellProps}
              className={cn(
                "px-2 whitespace-nowrap",
                col.numeric && "text-right font-mono",
                col.className,
                cellProps?.className,
              )}
            >
              {col.cell(row, rowIndex)}
            </Tag>
          );
        })}
      </tr>
    );
  };

  return (
    <div
      ref={setContainerRef}
      data-slot="data-table-container"
      className={cn(
        "no-scrollbar max-w-full overflow-x-auto",
        virtualized && "max-h-full overflow-y-auto",
        containerClassName,
      )}
    >
      <table
        data-slot="data-table"
        data-density={density}
        className={cn(
          "w-full border-collapse text-left",
          dense ? "text-caption" : "text-body",
          INSET[inset],
          (stickyHeader || virtualized) &&
            "[&_thead_tr]:sticky [&_thead_tr]:top-0 [&_thead_tr]:z-2",
          hasSticky && PIN_COLS,
          className,
        )}
        {...props}
      >
        <thead className={cn((stickyHeader || virtualized) && "bg-surface-card")}>
          <tr className={cn("h-row-dense border-b border-line", headerRowClassName)}>
            {columns.map((col) => {
              const Tag = hasSticky && !col.sticky ? "td" : "th";
              const headerProps = col.headerProps;
              return (
                <Tag
                  key={col.id}
                  scope={Tag === "th" ? "col" : undefined}
                  {...headerProps}
                  className={cn(
                    "px-2 text-caption font-normal whitespace-nowrap text-fg-muted",
                    col.numeric && "text-right",
                    col.className,
                    headerProps?.className,
                  )}
                >
                  {col.header}
                </Tag>
              );
            })}
          </tr>
        </thead>
        <tbody className="text-fg">
          {data.length === 0 && emptyState !== undefined && (
            <tr>
              <td colSpan={columns.length}>{emptyState}</td>
            </tr>
          )}
          {virtualized ? (
            <>
              {paddingTop > 0 && (
                <tr>
                  <td style={{ height: paddingTop }} colSpan={columns.length} />
                </tr>
              )}
              {virtualRows.map((vr) => {
                const row = data[vr.index];
                return row === undefined
                  ? null
                  : renderRow(row, vr.index, virtualizer.measureElement);
              })}
              {paddingBottom > 0 && (
                <tr>
                  <td style={{ height: paddingBottom }} colSpan={columns.length} />
                </tr>
              )}
            </>
          ) : (
            data.map((row, rowIndex) => renderRow(row, rowIndex))
          )}
        </tbody>
      </table>
      {footer}
    </div>
  );
}

export { DataTable, DataTableSortButton };
export type {
  DataTableCardCollapse,
  DataTableCellProps,
  DataTableColumn,
  DataTableProps,
  DataTableRowElement,
  DataTableRowProps,
  DataTableSortButtonProps,
  DataTableVirtualize,
} from "./data-table-types.ts";
