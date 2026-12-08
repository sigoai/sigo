// Sort direction, arrow glyph, and screen-reader label (shared by `SortControl` / `SortHeader`).
import type { IconName } from "../../foundation/iconName.ts";

/** Sort direction. */
export type SortDirection = "asc" | "desc";

/** Glyph names for direction arrows: shared across both sort primitives. */
export const SORT_ARROW_ICON: Readonly<Record<SortDirection, IconName>> = {
  asc: "arrow-up",
  desc: "arrow-down",
};

/** Accessibility label for sort direction. */
export function sortDirectionLabel(direction: SortDirection): string {
  return direction === "asc" ? "Ascending" : "Descending";
}
