import type { TaskRow } from "../contract.ts";
import { computeDueDateWindow } from "./due-date.ts";
import { TASK_PRIORITY_WEIGHT, type TaskPriority } from "./priority.ts";
import {
  DEFAULT_TASK_STATUSES,
  TASK_CATEGORY_LABELS,
  TASK_CATEGORY_LIST_ORDER,
  isStatusCategoryClosed,
  isStatusCategoryDefaultFolded,
  type TaskStatusCategory,
  type TaskStatusRow,
} from "./statuses.ts";

// Fast local-replica Task query engine: scope (My tasks / All tasks), filters, category grouping,
// within-group priority sorting, and identifier/title/description search with match snippets.
// Designed to stay well under the 50 ms budget over 10,000 Tasks (Decision 0124).

export type TaskListScope = "all" | "mine";

export type TaskDueDateFilter = "overdue" | "due_soon" | "has_due_date" | "no_due_date";

export interface TaskListFilters {
  readonly statusIds?: readonly string[] | undefined;
  readonly categories?: readonly TaskStatusCategory[] | undefined;
  readonly priorities?: readonly TaskPriority[] | undefined;
  readonly ownerIds?: readonly (string | null)[] | undefined;
  readonly dueDate?: TaskDueDateFilter | undefined;
}

export interface TaskSearchMatch {
  readonly field: "identifier" | "title" | "description";
  readonly snippet: string;
  readonly matchStart: number;
  readonly matchEnd: number;
}

export interface TaskCategoryGroup {
  readonly category: TaskStatusCategory;
  readonly label: string;
  readonly isClosed: boolean;
  readonly defaultFolded: boolean;
  readonly tasks: readonly TaskRow[];
  readonly count: number;
}

export interface QueryTasksOptions {
  readonly tasks: readonly TaskRow[];
  readonly statuses?: readonly TaskStatusRow[] | undefined;
  readonly scope?: TaskListScope | undefined;
  readonly currentAccountId?: string | null | undefined;
  readonly filters?: TaskListFilters | undefined;
  readonly search?: string | undefined;
  readonly now?: number | undefined;
  readonly includeEmptyOpenGroups?: boolean | undefined;
}

export interface QueryTasksResult {
  readonly groups: readonly TaskCategoryGroup[];
  readonly totalCount: number;
  readonly matchesByTaskId: ReadonlyMap<string, TaskSearchMatch>;
}

export interface TaskSearchHit {
  readonly task: TaskRow;
  readonly match: TaskSearchMatch;
}

export interface SearchTasksOptions {
  readonly limit?: number | undefined;
}

export interface TaskCommandFilters {
  readonly status?: string | undefined;
  readonly priority?: TaskPriority | undefined;
  readonly owner?: string | undefined;
  readonly search?: string | undefined;
}

export function selectTaskRows(
  tasks: readonly TaskRow[],
  statuses: readonly TaskStatusRow[],
  filters: TaskCommandFilters,
  accountId: string,
): readonly TaskRow[] {
  const status = filters.status?.toLowerCase();
  const statusIds = status
    ? statuses
        .filter((entry) => entry.id.toLowerCase() === status || entry.name.toLowerCase() === status)
        .map((entry) => entry.id)
    : undefined;
  if (statusIds?.length === 0) return [];
  const owner = filters.owner === "me" ? accountId : filters.owner;
  return queryTasks({
    tasks,
    statuses,
    filters: {
      statusIds,
      priorities: filters.priority ? [filters.priority] : undefined,
      ownerIds: owner === undefined ? undefined : [owner === "unassigned" ? null : owner],
    },
    search: filters.search,
  }).groups.flatMap((group) => group.tasks);
}

const SNIPPET_CONTEXT_BEFORE = 28;
const SNIPPET_CONTEXT_AFTER = 64;

function buildSnippet(
  source: string,
  index: number,
  queryLength: number,
): { readonly snippet: string; readonly matchStart: number; readonly matchEnd: number } {
  const start = Math.max(0, index - SNIPPET_CONTEXT_BEFORE);
  const end = Math.min(source.length, index + queryLength + SNIPPET_CONTEXT_AFTER);
  const prefix = start > 0 ? "..." : "";
  const suffix = end < source.length ? "..." : "";
  const slice = source.slice(start, end).replace(/\s+/g, " ");
  const rawMatchOffset = index - start;
  const snippet = `${prefix}${slice}${suffix}`;
  const matchStart = Math.min(prefix.length + rawMatchOffset, snippet.length);
  const matchEnd = Math.min(matchStart + queryLength, snippet.length);
  return { snippet, matchStart, matchEnd };
}

function matchTaskSearch(task: TaskRow, normalizedQuery: string): TaskSearchMatch | null {
  const queryLen = normalizedQuery.length;

  // 1. Identifier or numeric match (`PAY-41` or `41`).
  if (task.identifier !== null) {
    const idLower = task.identifier.toLowerCase();
    const idIdx = idLower.indexOf(normalizedQuery);
    if (idIdx >= 0) {
      return {
        field: "identifier",
        snippet: task.identifier,
        matchStart: idIdx,
        matchEnd: idIdx + queryLen,
      };
    }
  } else if (task.number !== null) {
    const numStr = String(task.number);
    const numIdx = numStr.indexOf(normalizedQuery);
    if (numIdx >= 0) {
      return {
        field: "identifier",
        snippet: numStr,
        matchStart: numIdx,
        matchEnd: numIdx + queryLen,
      };
    }
  }

  // 2. Title match.
  const titleIdx = task.title.toLowerCase().indexOf(normalizedQuery);
  if (titleIdx >= 0) {
    return {
      field: "title",
      snippet: task.title,
      matchStart: titleIdx,
      matchEnd: titleIdx + queryLen,
    };
  }

  // 3. Description markdown snapshot match.
  if (task.descriptionMarkdown.length > 0) {
    const descIdx = task.descriptionMarkdown.toLowerCase().indexOf(normalizedQuery);
    if (descIdx >= 0) {
      const { snippet, matchStart, matchEnd } = buildSnippet(
        task.descriptionMarkdown,
        descIdx,
        queryLen,
      );
      return {
        field: "description",
        snippet,
        matchStart,
        matchEnd,
      };
    }
  }

  return null;
}

function compareTasksByPriority(a: TaskRow, b: TaskRow): number {
  const weightDiff = TASK_PRIORITY_WEIGHT[a.priority] - TASK_PRIORITY_WEIGHT[b.priority];
  if (weightDiff !== 0) return weightDiff;
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
  const numA = a.number ?? Number.MAX_SAFE_INTEGER;
  const numB = b.number ?? Number.MAX_SAFE_INTEGER;
  return numB - numA;
}

function matchesDueDateFilter(
  dueDate: string | null,
  filter: TaskDueDateFilter,
  todayIso: string,
  soonEndIso: string,
): boolean {
  switch (filter) {
    case "overdue":
      return dueDate !== null && dueDate < todayIso;
    case "due_soon":
      return dueDate !== null && dueDate >= todayIso && dueDate <= soonEndIso;
    case "has_due_date":
      return dueDate !== null;
    case "no_due_date":
      return dueDate === null;
  }
}

/**
 * Filters, searches, groups by fixed status category (`Started -> Unstarted -> Backlog ->
 * folded Completed & Canceled`), and sorts within each group by Priority.
 */
export function queryTasks(options: QueryTasksOptions): QueryTasksResult {
  const statuses =
    options.statuses && options.statuses.length > 0 ? options.statuses : DEFAULT_TASK_STATUSES;
  const categoryByStatusId = new Map<string, TaskStatusCategory>();
  for (let i = 0; i < statuses.length; i += 1) {
    const status = statuses[i];
    if (status) categoryByStatusId.set(status.id, status.category);
  }

  const filters = options.filters;
  const scope = options.scope ?? "all";
  const currentAccountId = options.currentAccountId ?? null;
  const statusIdSet =
    filters?.statusIds && filters.statusIds.length > 0 ? new Set(filters.statusIds) : null;
  const categorySet =
    filters?.categories && filters.categories.length > 0 ? new Set(filters.categories) : null;
  const prioritySet =
    filters?.priorities && filters.priorities.length > 0 ? new Set(filters.priorities) : null;
  const ownerIdSet =
    filters?.ownerIds && filters.ownerIds.length > 0 ? new Set(filters.ownerIds) : null;
  const dueDateFilter = filters?.dueDate;
  const { todayIso, soonEndIso } =
    dueDateFilter !== undefined
      ? computeDueDateWindow(options.now ?? Date.now())
      : { todayIso: "", soonEndIso: "" };

  const normalizedSearch = options.search ? options.search.trim().toLowerCase() : "";
  const hasSearch = normalizedSearch.length > 0;

  const buckets: Record<TaskStatusCategory, TaskRow[]> = {
    started: [],
    unstarted: [],
    backlog: [],
    completed: [],
    canceled: [],
  };
  const matchesByTaskId = new Map<string, TaskSearchMatch>();
  let totalCount = 0;

  const tasks = options.tasks;
  for (let i = 0; i < tasks.length; i += 1) {
    const task = tasks[i];
    if (!task || task.deletedAt !== null) continue;

    if (scope === "mine" && (currentAccountId === null || task.ownerId !== currentAccountId)) {
      continue;
    }
    if (statusIdSet !== null && !statusIdSet.has(task.statusId)) continue;
    if (prioritySet !== null && !prioritySet.has(task.priority)) continue;
    if (ownerIdSet !== null && !ownerIdSet.has(task.ownerId)) continue;
    if (
      dueDateFilter !== undefined &&
      !matchesDueDateFilter(task.dueDate, dueDateFilter, todayIso, soonEndIso)
    ) {
      continue;
    }

    const category: TaskStatusCategory = categoryByStatusId.get(task.statusId) ?? "unstarted";
    if (categorySet !== null && !categorySet.has(category)) continue;

    if (hasSearch) {
      const match = matchTaskSearch(task, normalizedSearch);
      if (match === null) continue;
      matchesByTaskId.set(task.id, match);
    }

    buckets[category].push(task);
    totalCount += 1;
  }

  const includeEmptyOpenGroups = options.includeEmptyOpenGroups ?? false;
  const groups: TaskCategoryGroup[] = [];

  for (let i = 0; i < TASK_CATEGORY_LIST_ORDER.length; i += 1) {
    const category = TASK_CATEGORY_LIST_ORDER[i];
    if (!category) continue;
    const bucket = buckets[category];
    const closed = isStatusCategoryClosed(category);
    if (bucket.length === 0 && (closed || !includeEmptyOpenGroups)) {
      continue;
    }
    bucket.sort(compareTasksByPriority);
    groups.push({
      category,
      label: TASK_CATEGORY_LABELS[category],
      isClosed: closed,
      defaultFolded: isStatusCategoryDefaultFolded(category),
      tasks: bucket,
      count: bucket.length,
    });
  }

  return {
    groups,
    totalCount,
    matchesByTaskId,
  };
}

const MATCH_FIELD_RANK: Readonly<Record<TaskSearchMatch["field"], number>> = {
  identifier: 0,
  title: 1,
  description: 2,
};

/**
 * Ranked full-text Task search over identifier/number, title, and description markdown snapshot
 * for the `⌘K` command menu (Decision 0124).
 */
export function searchTasks(
  tasks: readonly TaskRow[],
  rawQuery: string,
  options?: SearchTasksOptions,
): readonly TaskSearchHit[] {
  const normalizedQuery = rawQuery.trim().toLowerCase();
  if (normalizedQuery.length === 0) return [];

  const identifierHits: TaskSearchHit[] = [];
  const titleHits: TaskSearchHit[] = [];
  const descriptionHits: TaskSearchHit[] = [];

  for (let i = 0; i < tasks.length; i += 1) {
    const task = tasks[i];
    if (!task || task.deletedAt !== null) continue;
    const match = matchTaskSearch(task, normalizedQuery);
    if (!match) continue;
    const hit: TaskSearchHit = { task, match };
    if (match.field === "identifier") {
      identifierHits.push(hit);
    } else if (match.field === "title") {
      titleHits.push(hit);
    } else {
      descriptionHits.push(hit);
    }
  }

  const compareHits = (a: TaskSearchHit, b: TaskSearchHit): number => {
    const fieldDiff = MATCH_FIELD_RANK[a.match.field] - MATCH_FIELD_RANK[b.match.field];
    if (fieldDiff !== 0) return fieldDiff;
    return compareTasksByPriority(a.task, b.task);
  };

  identifierHits.sort(compareHits);
  titleHits.sort(compareHits);
  descriptionHits.sort(compareHits);

  const combined = [...identifierHits, ...titleHits, ...descriptionHits];
  const limit = options?.limit;
  return limit !== undefined && limit >= 0 ? combined.slice(0, limit) : combined;
}
