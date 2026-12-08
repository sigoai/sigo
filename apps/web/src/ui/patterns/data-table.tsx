import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown } from "lucide-react";
import * as React from "react";

import { useIsMobile } from "../hooks/use-mobile.ts";
import { cn } from "../lib/utils.ts";

interface DataTableColumn<T> {
  id: string;
  header: React.ReactNode;
  cell: (row: T, rowIndex: number) => React.ReactNode;
  /**
   * Column label in card layout. Defaults to `header` -- however, if `header` is an
   * interactive header (such as a Close All / Cancel All bulk action button), the fallback
   * duplicates it on every card. Such columns must explicitly provide `mobileHeader` (plain text or `""`).
   */
  mobileHeader?: React.ReactNode;
  /** Collapsible cards: key column kept visible while collapsed (defaults to first 3 regular columns) */
  cardSummary?: boolean;
  /** Sticky column: pinned on horizontal scroll in desktop mode; promoted to card header row in card mode */
  sticky?: boolean;
  /** Promoted to card header only (identity column); stays a normal column in desktop table without pinning or changing header semantics */
  cardHeader?: boolean;
  /** Extra props for header `<th>` (e.g., `aria-sort` / `onClick` for sortable columns) */
  headerProps?: React.ThHTMLAttributes<HTMLTableCellElement>;
  /** Extra props for cell `<td>`; applied to `<dd>` in card mode */
  cellProps?: (row: T, rowIndex: number) => DataTableCellProps;
  /** Numeric column: right-aligns header and cells with `font-mono` (Inter + tnum) */
  numeric?: boolean;
  /** Layout classes such as column width, applied to both header and cells */
  className?: string;
}

/** `<td>` props + `data-*` (e.g. testid); TS `TdHTMLAttributes` omits `data-*`. */
type DataTableCellProps = React.TdHTMLAttributes<HTMLTableCellElement> & {
  readonly [K in `data-${string}`]?: string | undefined;
};

type DataTableRowElement = HTMLTableRowElement | HTMLDListElement;
type DataTableRowProps = React.HTMLAttributes<DataTableRowElement> & {
  readonly [K in `data-${string}`]?: string | number | undefined;
};

interface DataTableCardCollapse {
  isExpanded: (rowKey: React.Key) => boolean;
  onToggle: (rowKey: React.Key) => void;
  expandLabel: string;
  collapseLabel: string;
}

interface DataTableVirtualize {
  /** Estimated row height (px); automatically corrected after rows are measured */
  estimateRowHeight?: number;
  overscan?: number;
  /** Scrolls back to top when changed (panel / tab reopened) */
  resetKey?: unknown;
}

interface DataTableProps<T> extends Omit<React.ComponentProps<"table">, "children"> {
  columns: readonly DataTableColumn<T>[];
  data: readonly T[];
  getRowKey: (row: T, rowIndex: number) => React.Key;
  /** `dense`: dense tables like order books / trades (`--row-dense` + `caption`); default: list pages (`--row` + `body`) */
  density?: "default" | "dense" | undefined;
  /** First/last column horizontal padding: `page` aligns to `--page-x`, default `panel` aligns to `--panel-p` */
  inset?: "panel" | "page" | undefined;
  /** Sticky table header (when host is a scroll container) */
  stickyHeader?: boolean | undefined;
  /** Full-row content shown when data is empty (typically EmptyState) */
  emptyState?: React.ReactNode;
  /** Extra row props (`data-*`, whole-row click, etc.); applied to `<tr>` in table mode and `<dl>` in card mode */
  getRowProps?: ((row: T, rowIndex: number) => DataTableRowProps) | undefined;
  /**
   * Table / card branch: `auto` (default) follows global `useIsMobile` (<768px); `card` / `table` lets host force its own breakpoint.
   */
  layout?: "auto" | "table" | "card" | undefined;
  /** Columns per row in card mode (1-10, default 1: label / value arranged side by side) */
  cardColumns?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | undefined;
  /** Card collapse: shows only summary columns + chevron by default; expanded state keyed by row key (stable across sorting) */
  cardCollapse?: DataTableCardCollapse | undefined;
  /** Card footer (hidden when collapsed), rendered after columns */
  cardFooter?: ((row: T, rowIndex: number) => React.ReactNode) | undefined;
  /** Content after table / card list (paginator, load more) */
  footer?: React.ReactNode;
  /** className / ref for the scroll container (horizontal scroll + vertical scroll when virtualized) */
  containerClassName?: string | undefined;
  containerRef?: React.Ref<HTMLDivElement> | undefined;
  /** Extra row className (for status-based row styling) */
  rowClassName?: (string | ((row: T, rowIndex: number) => string)) | undefined;
  /** Extra header row className */
  headerRowClassName?: string | undefined;
  /** Row virtualization (long lists): scroll container scrolls vertically and requires fixed height / `max-h`; desktop table mode only */
  virtualize?: (DataTableVirtualize | true) | undefined;
}

const INSET = {
  panel: "[&_tr>*:first-child]:pl-panel-p [&_tr>*:last-child]:pr-panel-p",
  page: "[&_tr>*:first-child]:pl-page-x [&_tr>*:last-child]:pr-page-x",
} as const;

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

/**
 * Sticky columns: `<th>` pinned at start / end with an opaque background; row hover overlays only background-image
 * (`--fill-faint` is semi-transparent, so the base background must stay opaque to prevent horizontally scrolled content from bleeding through).
 */
const PIN_COLS =
  "[&_tr_th]:sticky [&_tr_th]:z-1 [&_tr_th]:bg-inherit [&_tbody_tr_th]:bg-surface-card [&_tr_th:first-child]:left-0 [&_tr_th:last-child]:right-0 [@media(hover:hover)]:hover:[&_tbody_tr:hover_th]:bg-[linear-gradient(var(--fill-faint),var(--fill-faint))]";

interface DataTableSortButtonProps extends Omit<React.ComponentProps<"button">, "type"> {
  /** Current sort direction; `null` = column is not currently sorted (shows neutral icon) */
  direction: "asc" | "desc" | null;
  /** Header alignment: `end` for numeric columns */
  align?: "start" | "end" | undefined;
}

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

function resolveRowClassName<T>(
  rowClassName: DataTableProps<T>["rowClassName"],
  row: T,
  rowIndex: number,
) {
  return typeof rowClassName === "function" ? rowClassName(row, rowIndex) : rowClassName;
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
    estimateSize: () => virtualOptions.estimateRowHeight ?? (dense ? 28 : 36),
    overscan: virtualOptions.overscan ?? 5,
  });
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
function DataTableCards<T>({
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
};
