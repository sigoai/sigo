import {
  TASK_LABEL_MATCH_MODES,
  type TaskDueDateFilter,
  type TaskListFilters,
} from "@sigo/tasks/contract";

export const FILTER_CHIP_CLASS =
  "inline-flex h-6.5 cursor-pointer items-center gap-1.5 rounded-capsule border-0 pr-2.5 pl-2.75 text-label outline-none focus-visible:ring-2 focus-visible:ring-line-focus";

export const DUE_DATE_OPTIONS: readonly {
  readonly value: TaskDueDateFilter;
  readonly label: string;
}[] = [
  { value: "overdue", label: "Overdue" },
  { value: "due_soon", label: "Due within 7 days" },
  { value: "has_due_date", label: "Has due date" },
  { value: "no_due_date", label: "No due date" },
] as const;

export function toggleInArray<T>(
  list: readonly T[] | undefined,
  value: T,
): readonly T[] | undefined {
  const current = list ?? [];
  const next = current.includes(value)
    ? current.filter((item) => item !== value)
    : [...current, value];
  return next.length > 0 ? next : undefined;
}

export function hasActiveTaskFilters(filters: TaskListFilters): boolean {
  return (
    (filters.statusIds !== undefined && filters.statusIds.length > 0) ||
    (filters.priorities !== undefined && filters.priorities.length > 0) ||
    (filters.ownerIds !== undefined && filters.ownerIds.length > 0) ||
    filters.dueDate !== undefined ||
    Boolean(filters.projectIds?.length) ||
    TASK_LABEL_MATCH_MODES.some((mode) => Boolean(filters.labels?.[mode].length))
  );
}
