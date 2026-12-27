import type { TaskRow } from "../contract.ts";
import { computeDueDateWindow } from "./due-date.ts";
import type { TaskPriority } from "./priority.ts";
import {
  DEFAULT_TASK_STATUSES,
  fallbackTaskStatus,
  isStatusCategoryClosed,
  isStatusCategoryDefaultFolded,
  orderTaskStatusesForList,
  resolveTaskStatus,
  resolveTaskStatusFilterSet,
  type TaskStatusCategory,
  type TaskStatusRow,
} from "./statuses.ts";
import {
  addTaskLabelCounts,
  compileTaskLabelFilter,
  normalizeTaskLabelFilter,
  requiresMissingTaskLabel,
  taskLabelMembership,
  type TaskLabelFilter,
  type TaskLabelFilterOption,
  type TaskLabelIndex,
} from "./task-label-filter.ts";
import {
  buildTaskListRows,
  type TaskListPresentationOptions,
  type TaskListPresentationRow,
} from "./task-list-rows.ts";
import { compareTasksByOrdering, type TaskOrdering } from "./task-ordering.ts";
import { taskStatusFilterIds } from "./task-status-filter.ts";

// Fast local-replica Task query engine: filters, category grouping,
// within-group priority sorting, and identifier/title/description search with match snippets.
// Designed to stay well under the 50 ms budget over 10,000 Tasks (Decision 0124).

/** Owner filter value that stands for the person who looks, so one View works for everyone. */
export const TASK_OWNER_ME = "me";

export type TaskDueDateFilter = "overdue" | "due_soon" | "has_due_date" | "no_due_date";

export interface TaskListFilters {
  /** Tasks in one of these statuses, or in a status of one of `categories`. */
  readonly statusIds?: readonly string[] | undefined;
  readonly categories?: readonly TaskStatusCategory[] | undefined;
  readonly priorities?: readonly TaskPriority[] | undefined;
  readonly projectIds?: readonly string[] | undefined;
  /** Account ids, `TASK_OWNER_ME`, or `null` for unassigned Tasks. */
  readonly ownerIds?: readonly (string | null)[] | undefined;
  readonly dueDate?: TaskDueDateFilter | undefined;
  readonly labels?: TaskLabelFilter | undefined;
}

export interface TaskSearchMatch {
  readonly field: "identifier" | "title" | "description";
  readonly snippet: string;
  readonly matchStart: number;
  readonly matchEnd: number;
}

export interface TaskStatusGroup {
  /** Live status id that owns this group (also the collapse/collapse-key identity). */
  readonly statusId: string;
  /** Full live status row, including color, category, and settings position for glyphs. */
  readonly status: TaskStatusRow;
  readonly category: TaskStatusCategory;
  readonly name: string;
  /** Alias of `name`, kept for the existing group header callers. */
  readonly label: string;
  readonly isClosed: boolean;
  readonly defaultFolded: boolean;
  readonly tasks: readonly TaskRow[];
  readonly listRows?: readonly TaskListPresentationRow[] | undefined;
  readonly count: number;
}

/** Existing name for status groups; list groups are now one status each (Decision 0154). */
export type TaskCategoryGroup = TaskStatusGroup;

export interface QueryTasksOptions {
  readonly tasks: readonly TaskRow[];
  readonly ordering?: TaskOrdering | undefined;
  readonly statuses?: readonly TaskStatusRow[] | undefined;
  readonly currentAccountId?: string | null | undefined;
  readonly filters?: TaskListFilters | undefined;
  readonly labelIndex?: TaskLabelIndex | undefined;
  readonly countLabelOptions?: boolean | undefined;
  readonly search?: string | undefined;
  readonly list?: TaskListPresentationOptions | undefined;
  readonly now?: number | undefined;
  readonly includeEmptyOpenGroups?: boolean | undefined;
}

export interface QueryTasksResult {
  readonly groups: readonly TaskStatusGroup[];
  readonly totalCount: number;
  readonly openCount: number;
  readonly labelCounts: ReadonlyMap<TaskLabelFilterOption, number>;
  /** Live status counts under every filter except `statusIds`, used by the Status filter. */
  readonly statusCounts: ReadonlyMap<string, number>;
  readonly matchesByTaskId: ReadonlyMap<string, TaskSearchMatch>;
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
  const { owner } = filters;
  return queryTasks({
    tasks,
    statuses,
    currentAccountId: accountId,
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

function matchTaskSearch(
  task: TaskRow,
  normalizedQuery: string,
  tokens: readonly string[],
): TaskSearchMatch | null {
  const queryLen = normalizedQuery.length;

  // 1. Identifier or numeric match (`PAY-41` or `41`).
  const idLower =
    task.identifier !== null
      ? task.identifier.toLowerCase()
      : task.number !== null
        ? String(task.number)
        : "";
  if (idLower.length > 0) {
    const idIdx = idLower.indexOf(normalizedQuery);
    if (idIdx >= 0) {
      return {
        field: "identifier",
        snippet: task.identifier ?? idLower,
        matchStart: idIdx,
        matchEnd: idIdx + queryLen,
      };
    }
  }

  // 2. Title exact-phrase match.
  const titleLower = task.title.toLowerCase();
  const titleIdx = titleLower.indexOf(normalizedQuery);
  if (titleIdx >= 0) {
    return {
      field: "title",
      snippet: task.title,
      matchStart: titleIdx,
      matchEnd: titleIdx + queryLen,
    };
  }

  // 3. Description exact-phrase match.
  const descLower =
    task.descriptionMarkdown.length > 0 ? task.descriptionMarkdown.toLowerCase() : "";
  if (descLower.length > 0) {
    const descIdx = descLower.indexOf(normalizedQuery);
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

  // 4. Multi-word token match (every whitespace-separated token must appear across identifier, title, or description).
  if (tokens.length <= 1) return null;

  let firstTitleIdx = -1;
  let firstTitleLen = 0;
  let firstDescIdx = -1;
  let firstDescLen = 0;
  let allInTitleOrId = true;

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) continue;
    const inId = idLower.length > 0 && idLower.includes(token);
    const tIdx = titleLower.indexOf(token);
    const inTitle = tIdx >= 0;
    const dIdx = descLower.length > 0 ? descLower.indexOf(token) : -1;
    const inDesc = dIdx >= 0;
    if (!inId && !inTitle && !inDesc) return null;
    if (inTitle && (firstTitleIdx < 0 || tIdx < firstTitleIdx)) {
      firstTitleIdx = tIdx;
      firstTitleLen = token.length;
    }
    if (!inId && !inTitle) {
      allInTitleOrId = false;
    }
    if (inDesc && (firstDescIdx < 0 || dIdx < firstDescIdx)) {
      firstDescIdx = dIdx;
      firstDescLen = token.length;
    }
  }

  if (allInTitleOrId && firstTitleIdx >= 0) {
    return {
      field: "title",
      snippet: task.title,
      matchStart: firstTitleIdx,
      matchEnd: firstTitleIdx + firstTitleLen,
    };
  }
  if (firstDescIdx >= 0) {
    const { snippet, matchStart, matchEnd } = buildSnippet(
      task.descriptionMarkdown,
      firstDescIdx,
      firstDescLen,
    );
    return {
      field: "description",
      snippet,
      matchStart,
      matchEnd,
    };
  }
  return {
    field: "identifier",
    snippet: task.identifier ?? idLower,
    matchStart: 0,
    matchEnd: 0,
  };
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
 * Filters, searches, groups by live status (Decision 0154: open statuses in reverse settings order
 * within Started -> Unstarted -> Backlog, then each Completed and Canceled status in settings order),
 * and sorts within each group by Priority.
 */
export function queryTasks(options: QueryTasksOptions): QueryTasksResult {
  const statuses =
    options.statuses && options.statuses.length > 0 ? options.statuses : DEFAULT_TASK_STATUSES;
  const statusById = new Map<string, TaskStatusRow>();
  for (const status of statuses) statusById.set(status.id, status);
  const orderedStatuses = orderTaskStatusesForList(statuses);
  const groupById = new Map<
    string,
    { readonly status: TaskStatusRow; readonly bucket: TaskRow[] }
  >();
  for (const status of orderedStatuses) groupById.set(status.id, { status, bucket: [] });
  const unknownStatuses = new Map<string, TaskStatusRow>();

  const filters = options.filters;
  const currentAccountId = options.currentAccountId ?? null;
  const statusFilterIds = taskStatusFilterIds(filters, statuses);
  // A category without any status left matches nothing rather than everything.
  const statusIdSet =
    resolveTaskStatusFilterSet(statusFilterIds, statusById) ??
    (filters?.categories?.length ? new Set<string>() : null);
  const prioritySet =
    filters?.priorities && filters.priorities.length > 0 ? new Set(filters.priorities) : null;
  const projectIdSet = filters?.projectIds?.length ? new Set(filters.projectIds) : null;
  const ownerIdSet =
    filters?.ownerIds && filters.ownerIds.length > 0
      ? new Set(
          // Without an account nobody is "me", which matches no owner.
          filters.ownerIds.map((id) =>
            id === TASK_OWNER_ME ? (currentAccountId ?? TASK_OWNER_ME) : id,
          ),
        )
      : null;
  const dueDateFilter = filters?.dueDate;
  const { todayIso, soonEndIso } =
    dueDateFilter !== undefined
      ? computeDueDateWindow(options.now ?? Date.now())
      : { todayIso: "", soonEndIso: "" };

  const normalizedSearch = options.search ? options.search.trim().toLowerCase() : "";
  const hasSearch = normalizedSearch.length > 0;
  const searchTokens = hasSearch ? normalizedSearch.split(/\s+/).filter(Boolean) : [];

  const matchesByTaskId = new Map<string, TaskSearchMatch>();
  const labelCounts = new Map<TaskLabelFilterOption, number>();
  const statusCounts = new Map<string, number>();
  const labelIndex = options.labelIndex;
  // Most labeled Tasks have one label. Reuse its resolved membership across Tasks in this query.
  const singleLabelMembership = new Map<string, ReadonlySet<TaskLabelFilterOption>>();
  const countLabelOptions = options.countLabelOptions ?? true;
  const selectedLabels =
    labelIndex && filters?.labels
      ? normalizeTaskLabelFilter(filters.labels, labelIndex)
      : undefined;
  const matchesLabels =
    labelIndex && filters?.labels && requiresMissingTaskLabel(filters.labels, labelIndex)
      ? () => false
      : selectedLabels &&
          selectedLabels.any.length + selectedLabels.all.length + selectedLabels.none.length > 0
        ? compileTaskLabelFilter(selectedLabels)
        : undefined;
  let totalCount = 0;
  let openCount = 0;

  const tasks = options.tasks;
  for (let i = 0; i < tasks.length; i += 1) {
    const task = tasks[i];
    if (!task || task.deletedAt !== null) continue;
    if (options.list?.subTasks === "hidden" && task.parentTaskId !== null) continue;

    let group = groupById.get(task.statusId);
    if (group === undefined) {
      const resolved = resolveTaskStatus(task.statusId, statusById);
      const existing = resolved === undefined ? undefined : groupById.get(resolved.id);
      if (existing !== undefined) {
        group = existing;
      } else {
        const id = resolved?.id ?? task.statusId;
        let status = resolved ?? unknownStatuses.get(id);
        if (status === undefined) {
          status = fallbackTaskStatus(id);
          unknownStatuses.set(id, status);
        }
        group = { status, bucket: [] };
        groupById.set(id, group);
      }
    }
    const status = group.status;
    const resolvedStatusId = status.id;
    if (prioritySet !== null && !prioritySet.has(task.priority)) continue;
    if (ownerIdSet !== null && !ownerIdSet.has(task.ownerId)) continue;
    if (projectIdSet !== null && (task.projectId === null || !projectIdSet.has(task.projectId)))
      continue;
    if (
      dueDateFilter !== undefined &&
      !matchesDueDateFilter(task.dueDate, dueDateFilter, todayIso, soonEndIso)
    ) {
      continue;
    }

    const category: TaskStatusCategory = status.category;

    const match = hasSearch ? matchTaskSearch(task, normalizedSearch, searchTokens) : null;
    if (hasSearch && match === null) continue;

    if (labelIndex) {
      const countLabels = countLabelOptions && !isStatusCategoryClosed(category);
      if (countLabels || matchesLabels) {
        const soleId = task.labelIds?.length === 1 ? task.labelIds[0] : undefined;
        let membership = soleId === undefined ? undefined : singleLabelMembership.get(soleId);
        if (membership === undefined) {
          membership = taskLabelMembership(task.labelIds, labelIndex);
          if (soleId !== undefined) singleLabelMembership.set(soleId, membership);
        }
        if (countLabels) addTaskLabelCounts(labelCounts, membership);
        if (matchesLabels && !matchesLabels(membership)) continue;
      }
    }
    statusCounts.set(resolvedStatusId, (statusCounts.get(resolvedStatusId) ?? 0) + 1);
    if (statusIdSet !== null && !statusIdSet.has(resolvedStatusId)) continue;
    if (match) matchesByTaskId.set(task.id, match);
    group.bucket.push(task);
    totalCount += 1;
  }

  const includeEmptyOpenGroups = options.includeEmptyOpenGroups ?? false;
  const groups: TaskStatusGroup[] = [];
  const pushGroup = (status: TaskStatusRow) => {
    const bucket = groupById.get(status.id)?.bucket ?? [];
    const closed = isStatusCategoryClosed(status.category);
    if (!closed) openCount += bucket.length;
    if (bucket.length === 0 && (closed || !includeEmptyOpenGroups)) return;
    bucket.sort((a, b) => compareTasksByOrdering(a, b, options.ordering ?? "priority"));
    groups.push({
      statusId: status.id,
      status,
      category: status.category,
      name: status.name,
      label: status.name,
      isClosed: closed,
      defaultFolded: isStatusCategoryDefaultFolded(status.category),
      tasks: bucket,
      listRows: options.list && buildTaskListRows(bucket, options.list),
      count: bucket.length,
    });
  };

  for (const status of orderedStatuses) pushGroup(status);
  for (const status of unknownStatuses.values()) pushGroup(status);

  return {
    groups,
    totalCount,
    openCount,
    labelCounts,
    statusCounts,
    matchesByTaskId,
  };
}
