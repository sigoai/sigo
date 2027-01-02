import { foldText } from "@sigo/commands";

import type { TaskRow } from "../contract.ts";
import { resolveAssigneeFilter, sameAssignee, type TaskAssigneeFilter } from "./assignee.ts";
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
import { selectTaskIdsWithSubTasks } from "./sub-task-progress.ts";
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
import { resolveTaskLabel, resolveTaskLabels, type TaskLabelReference } from "./task-labels.ts";
import {
  buildTaskListRows,
  type TaskListPresentationOptions,
  type TaskListPresentationRow,
} from "./task-list-rows.ts";
import {
  matchTask,
  parseTaskQuery,
  taskDescriptionHasWords,
  wordsMissingFromTask,
  type TaskMatch,
} from "./task-match.ts";
import { compareTasksByOrdering, type TaskOrdering } from "./task-ordering.ts";
import { taskStatusFilterIds } from "./task-status-filter.ts";

// Fast local-replica Task query engine: filters, category grouping,
// within-group priority sorting, and search by the rule in `task-match.ts`.
// Designed to stay well under the 50 ms budget over 10,000 Tasks (Decision 0124).

/** Assignee filter value that stands for the person who looks, so one View works for everyone. */

export type TaskDueDateFilter = "overdue" | "due_soon" | "has_due_date" | "no_due_date";

export interface TaskListFilters {
  /** Tasks in one of these statuses, or in a status of one of `categories`. */
  readonly statusIds?: readonly string[] | undefined;
  readonly categories?: readonly TaskStatusCategory[] | undefined;
  readonly priorities?: readonly TaskPriority[] | undefined;
  readonly projectIds?: readonly string[] | undefined;
  /** Assignees, `TASK_ASSIGNEE_ME`, or `null` for unassigned Tasks. */
  readonly assignees?: readonly TaskAssigneeFilter[] | undefined;
  readonly dueDate?: TaskDueDateFilter | undefined;
  readonly labels?: TaskLabelFilter | undefined;
  /** Only Tasks with a direct sub-task, whether or not the sub-task itself matches. */
  readonly hasSubTasks?: true | undefined;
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
  /** Tasks that the View has in this group, whether or not the search finds them. */
  readonly viewCount: number;
}

/** What to search for. The names of labels are part of the rule, so a search cannot leave them out. */
export interface TaskSearch {
  readonly text: string;
  readonly labels: TaskLabelIndex<TaskLabelReference & { readonly name: string }>;
  /** Adds the Tasks that are found only by their description, in their own groups. */
  readonly includeDescriptions?: boolean | undefined;
}

/** Existing name for status groups; list groups are now one status each (Decision 0154). */
export type TaskCategoryGroup = TaskStatusGroup;

export interface QueryTasksOptions {
  readonly tasks: readonly TaskRow[];
  readonly ordering?: TaskOrdering | undefined;
  readonly statuses?: readonly TaskStatusRow[] | undefined;
  readonly currentAccountId?: string | null | undefined;
  readonly ownBotIds?: readonly string[] | undefined;
  readonly filters?: TaskListFilters | undefined;
  readonly labelIndex?: TaskLabelIndex | undefined;
  readonly countLabelOptions?: boolean | undefined;
  readonly search?: TaskSearch | undefined;
  readonly list?: TaskListPresentationOptions | undefined;
  readonly now?: number | undefined;
  /** Also keeps a closed group that has Tasks when the search finds none of them, so columns stay in place. */
  readonly includeEmptyOpenGroups?: boolean | undefined;
}

export interface QueryTasksResult {
  readonly groups: readonly TaskStatusGroup[];
  readonly totalCount: number;
  readonly openCount: number;
  readonly labelCounts: ReadonlyMap<TaskLabelFilterOption, number>;
  /** Live status counts under every filter except `statusIds`, used by the Status filter. */
  readonly statusCounts: ReadonlyMap<string, number>;
  /** Tasks that the View has, whether or not the search finds them. */
  readonly viewCount: number;
  /** Tasks of the View that are found only by their description, shown or not. */
  readonly descriptionCount: number;
  /**
   * Tasks that the filters leave out and `All tasks` would show: those found by number, title or label, or where no
   * Task at all is found by these, those that only their description has.
   */
  readonly outsideViewCount: number;
  /** Where the search matches a Task. It is worked out when asked, because a list shows few rows at a time. */
  readonly matchOf: (task: TaskRow) => TaskMatch | null;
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

const NO_NAMES: readonly string[] = [];
const NO_WORDS: ReturnType<typeof wordsMissingFromTask> = [];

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
    { readonly status: TaskStatusRow; readonly bucket: TaskRow[]; viewCount: number }
  >();
  for (const status of orderedStatuses)
    groupById.set(status.id, { status, bucket: [], viewCount: 0 });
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
  const assignees = resolveAssigneeFilter(filters?.assignees, currentAccountId, options.ownBotIds);
  const dueDateFilter = filters?.dueDate;
  const { todayIso, soonEndIso } =
    dueDateFilter !== undefined
      ? computeDueDateWindow(options.now ?? Date.now())
      : { todayIso: "", soonEndIso: "" };

  const search = options.search;
  const query = search ? parseTaskQuery(search.text) : null;
  const foldedLabelNames = new Map<string, string>();
  if (query && search)
    for (const id of search.labels.keys()) {
      const label = resolveTaskLabel(id, search.labels);
      if (label) foldedLabelNames.set(id, foldText(label.name));
    }
  const foldedNamesOf = ({ labelIds }: TaskRow): readonly string[] =>
    labelIds?.length
      ? labelIds.map((id) => foldedLabelNames.get(id)).filter((name) => name !== undefined)
      : NO_NAMES;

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
  let viewCount = 0;
  let descriptionCount = 0;
  let foundAnywhere = 0;
  let foundInView = 0;

  const tasks = options.tasks;
  const idsWithSubTasks = filters?.hasSubTasks ? selectTaskIdsWithSubTasks(tasks) : null;
  for (let i = 0; i < tasks.length; i += 1) {
    const task = tasks[i];
    if (!task || task.deletedAt !== null) continue;
    // Before the filters, because what they leave out is counted too.
    const missing = query ? wordsMissingFromTask(query, task, foldedNamesOf(task)) : NO_WORDS;
    const found = missing.length === 0;
    if (found) foundAnywhere += 1;
    if (options.list?.subTasks === "hidden" && task.parentTaskId !== null) continue;
    if (idsWithSubTasks !== null && !idsWithSubTasks.has(task.id)) continue;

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
        group = { status, bucket: [], viewCount: 0 };
        groupById.set(id, group);
      }
    }
    const status = group.status;
    const resolvedStatusId = status.id;
    if (prioritySet !== null && !prioritySet.has(task.priority)) continue;
    if (
      filters?.assignees?.length &&
      !assignees?.some((value) => sameAssignee(value, task.assignee))
    )
      continue;
    if (projectIdSet !== null && (task.projectId === null || !projectIdSet.has(task.projectId)))
      continue;
    if (
      dueDateFilter !== undefined &&
      !matchesDueDateFilter(task.dueDate, dueDateFilter, todayIso, soonEndIso)
    ) {
      continue;
    }

    const category: TaskStatusCategory = status.category;

    const foundInDescription =
      query !== null && !found && taskDescriptionHasWords(query, task, missing);
    const shown = found || (foundInDescription && search?.includeDescriptions === true);

    if (labelIndex) {
      const countLabels = shown && countLabelOptions && !isStatusCategoryClosed(category);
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
    if (shown) statusCounts.set(resolvedStatusId, (statusCounts.get(resolvedStatusId) ?? 0) + 1);
    if (statusIdSet !== null && !statusIdSet.has(resolvedStatusId)) continue;
    viewCount += 1;
    group.viewCount += 1;
    if (found) foundInView += 1;
    if (foundInDescription) descriptionCount += 1;
    if (!shown) continue;
    group.bucket.push(task);
    totalCount += 1;
  }

  const includeEmptyGroups = options.includeEmptyOpenGroups ?? false;
  const groups: TaskStatusGroup[] = [];
  const pushGroup = (status: TaskStatusRow) => {
    const { bucket, viewCount: groupViewCount } = groupById.get(status.id) ?? {
      bucket: [],
      viewCount: 0,
    };
    const closed = isStatusCategoryClosed(status.category);
    if (!closed) openCount += bucket.length;
    if (bucket.length === 0 && (!includeEmptyGroups || (closed && groupViewCount === 0))) return;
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
      viewCount: groupViewCount,
    });
  };

  /** Where nothing matches at all, `All tasks` shows the descriptions at once, so those are counted. */
  function outsideViewCount(): number {
    if (!query) return 0;
    if (foundAnywhere > 0) return foundAnywhere - foundInView;
    let inDescriptions = 0;
    for (const task of tasks) {
      if (task.deletedAt !== null) continue;
      if (
        taskDescriptionHasWords(query, task, wordsMissingFromTask(query, task, foldedNamesOf(task)))
      )
        inDescriptions += 1;
    }
    return inDescriptions - descriptionCount;
  }

  for (const status of orderedStatuses) pushGroup(status);
  for (const status of unknownStatuses.values()) pushGroup(status);

  return {
    groups,
    totalCount,
    openCount,
    labelCounts,
    statusCounts,
    viewCount,
    descriptionCount,
    outsideViewCount: outsideViewCount(),
    matchOf: (task) =>
      query && search
        ? matchTask(query, task, resolveTaskLabels(task.labelIds ?? [], search.labels))
        : null,
  };
}
