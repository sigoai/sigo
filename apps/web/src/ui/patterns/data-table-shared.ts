import type { DataTableProps } from "./data-table-types.ts";

export function resolveRowClassName<T>(
  rowClassName: DataTableProps<T>["rowClassName"],
  row: T,
  rowIndex: number,
) {
  return typeof rowClassName === "function" ? rowClassName(row, rowIndex) : rowClassName;
}
