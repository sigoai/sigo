import type * as React from "react";

export interface DataTableColumn<T> {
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
export type DataTableCellProps = React.TdHTMLAttributes<HTMLTableCellElement> & {
  readonly [K in `data-${string}`]?: string | undefined;
};

export type DataTableRowElement = HTMLTableRowElement | HTMLDListElement;
export type DataTableRowProps = React.HTMLAttributes<DataTableRowElement> & {
  readonly [K in `data-${string}`]?: string | number | undefined;
};

export interface DataTableCardCollapse {
  isExpanded: (rowKey: React.Key) => boolean;
  onToggle: (rowKey: React.Key) => void;
  expandLabel: string;
  collapseLabel: string;
}

export interface DataTableVirtualize {
  /** Estimated row height (px); automatically corrected after rows are measured */
  estimateRowHeight?: number;
  overscan?: number;
  /** Scrolls back to top when changed (panel / tab reopened) */
  resetKey?: unknown;
}

export interface DataTableProps<T> extends Omit<React.ComponentProps<"table">, "children"> {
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

export interface DataTableSortButtonProps extends Omit<React.ComponentProps<"button">, "type"> {
  /** Current sort direction; `null` = column is not currently sorted (shows neutral icon) */
  direction: "asc" | "desc" | null;
  /** Header alignment: `end` for numeric columns */
  align?: "start" | "end" | undefined;
}
