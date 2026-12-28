import {
  resolveTaskStatus,
  TASK_CATEGORY_LABELS,
  TASK_LABEL_MATCH_MODES,
  type TaskDueDateFilter,
  type TaskListFilters,
  type TaskStatusCategory,
  type TaskStatusRow,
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
    Boolean(filters.categories?.length) ||
    (filters.priorities !== undefined && filters.priorities.length > 0) ||
    (filters.assignees !== undefined && filters.assignees.length > 0) ||
    filters.dueDate !== undefined ||
    Boolean(filters.projectIds?.length) ||
    TASK_LABEL_MATCH_MODES.some((mode) => Boolean(filters.labels?.[mode].length))
  );
}

export interface TaskStatusFilterSummaryItem {
  readonly key: string;
  readonly name: string;
  readonly category: TaskStatusCategory;
  readonly glyphStatus: TaskStatusRow;
}

/** Groups selected status ids into category names (when a whole category is selected) and status names. */
export function summarizeTaskStatusFilter(
  statusIds: readonly string[] | undefined,
  statuses: readonly TaskStatusRow[],
): readonly TaskStatusFilterSummaryItem[] {
  if (!statusIds?.length) return [];
  const allById = new Map(statuses.map((status) => [status.id, status]));
  const live = statuses
    .filter((status) => status.deletedAt === null && status.mergedIntoId === null)
    .toSorted((left, right) => left.position - right.position || left.id.localeCompare(right.id));
  const liveById = new Map(live.map((status) => [status.id, status]));
  const resolvedIds: string[] = [];
  const seenIds = new Set<string>();
  for (const id of statusIds) {
    const status = resolveTaskStatus(id, allById);
    if (!status || seenIds.has(status.id) || !liveById.has(status.id)) continue;
    seenIds.add(status.id);
    resolvedIds.push(status.id);
  }
  const selected = new Set(resolvedIds);
  const emittedCategories = new Set<TaskStatusCategory>();
  const emittedStatuses = new Set<string>();
  const summary: TaskStatusFilterSummaryItem[] = [];
  for (const id of resolvedIds) {
    const status = liveById.get(id);
    if (!status) continue;
    const category = status.category;
    const categoryStatuses = live.filter((entry) => entry.category === category);
    const categoryFullySelected =
      categoryStatuses.length > 0 && categoryStatuses.every((entry) => selected.has(entry.id));
    if (categoryFullySelected) {
      if (!emittedCategories.has(category)) {
        emittedCategories.add(category);
        const first = categoryStatuses[0];
        if (first) {
          summary.push({
            key: "category:" + category,
            name: TASK_CATEGORY_LABELS[category],
            category,
            glyphStatus: first,
          });
        }
      }
    } else if (!emittedStatuses.has(status.id)) {
      emittedStatuses.add(status.id);
      summary.push({
        key: "status:" + status.id,
        name: status.name,
        category,
        glyphStatus: status,
      });
    }
  }
  return summary;
}
