import { useStore } from "@sigo/state/react";
import {
  useWorkspaceSyncCollection,
  type UseWorkspaceSyncCollectionResult,
  type WorkspaceSyncSession,
} from "@sigo/workspaces/headless";
import { useEffect, useMemo, useState } from "react";

import {
  createTaskDiscussion,
  taskStatusesCollectionDescriptor,
  taskViewsCollectionDescriptor,
  tasksCollectionDescriptor,
  type TaskDiscussion,
  type TaskDiscussionThread,
} from "../client.ts";
import {
  DEFAULT_TASK_STATUSES,
  compareTaskViews,
  queryTasks,
  type QueryTasksOptions,
  type QueryTasksResult,
  type TaskListPresentationOptions,
  type TaskListFilters,
  type TaskLabelIndex,
  type TaskRow,
  type TaskStatusRow,
  type TaskViewRow,
} from "../contract.ts";
import { buildTaskListRows } from "../domain/task-list-rows.ts";

export {
  TASK_SYNC_COLLECTIONS,
  createTaskOptimistically,
  deleteTaskOptimistically,
  getDeletedTaskInfo,
  listTaskEvents,
  parseDeletedTaskConflict,
  resolveTaskByIdentifier,
  restoreTaskOptimistically,
  taskStatusesCollectionDescriptor,
  tasksCollectionDescriptor,
  updateTaskOptimistically,
  type CreateTaskOptimisticallyHandle,
  type CreateTaskOptimisticallyInput,
  type ResolveTaskByIdentifierOptions,
  type RestoreTaskOptimisticallyInput,
  type UpdateTaskOptimisticallyHandle,
  type UpdateTaskOptimisticallyInput,
} from "../client.ts";

export {
  queryTasks,
  findTaskStatusByRole,
  resolveTaskStatus,
  taskStatusNameKey,
  taskStatusPieFraction,
  type QueryTasksOptions,
  type QueryTasksResult,
  type TaskCategoryGroup,
  type TaskStatusGroup,
  type TaskDueDateFilter,
  type TaskListFilters,
  type TaskSearchMatch,
  type TaskStatusReference,
} from "../contract.ts";

/** Live-updating list of Tasks in `session`, backed by `@sigo/workspaces`'s sync client. */
export function useWorkspaceTasks(
  session: WorkspaceSyncSession,
): UseWorkspaceSyncCollectionResult<TaskRow> {
  return useWorkspaceSyncCollection(session, tasksCollectionDescriptor);
}

/** Live-updating list of Workspace statuses in `session`, falling back to the 8 default statuses while hydrating. */
export function useWorkspaceTaskStatuses(
  session: WorkspaceSyncSession,
): UseWorkspaceSyncCollectionResult<TaskStatusRow> {
  const result = useWorkspaceSyncCollection(session, taskStatusesCollectionDescriptor);
  return {
    items: result.items.length > 0 ? result.items : DEFAULT_TASK_STATUSES,
    isReady: result.isReady,
  };
}

/**
 * The comment threads of one Task, oldest first. Comments of other Tasks do not change the result, and
 * a thread that did not change stays the same object.
 */
export function useTaskDiscussion(
  session: WorkspaceSyncSession,
  taskId: string,
): {
  readonly threads: readonly TaskDiscussionThread[];
  /** Nothing that was said before is missing. Until then, comments that come in are not new. */
  readonly known: boolean;
} {
  const discussion = useMemo(() => createTaskDiscussion(session, taskId), [session, taskId]);
  const [knownDiscussion, setKnownDiscussion] = useState<TaskDiscussion>();
  useEffect(() => {
    let current = true;
    void discussion.load().then(() => {
      if (current) setKnownDiscussion(discussion);
    });
    return () => {
      current = false;
    };
  }, [discussion]);
  const threads = useStore(discussion, (state) => state);
  return { threads, known: knownDiscussion === discussion };
}

/** Live-updating saved Views this account may see, shared ones first, each in their set order. */
export function useWorkspaceTaskViews(
  session: WorkspaceSyncSession,
): UseWorkspaceSyncCollectionResult<TaskViewRow> {
  const { items, isReady } = useWorkspaceSyncCollection(session, taskViewsCollectionDescriptor);
  // Stable identity keeps the tab row from measuring itself again on every Task change.
  const sorted = useMemo(() => items.toSorted(compareTaskViews), [items]);
  return { items: sorted, isReady };
}

export interface UseFilteredWorkspaceTasksOptions {
  readonly ordering?: QueryTasksOptions["ordering"];
  readonly currentAccountId?: string | null | undefined;
  readonly filters?: TaskListFilters | undefined;
  readonly labelIndex?: TaskLabelIndex | undefined;
  readonly countLabelOptions?: boolean | undefined;
  readonly search?: string | undefined;
  readonly list?: TaskListPresentationOptions | undefined;
  readonly now?: number | undefined;
  readonly includeEmptyOpenGroups?: boolean | undefined;
}

export interface UseFilteredWorkspaceTasksResult extends QueryTasksResult {
  readonly statuses: readonly TaskStatusRow[];
  readonly tasks: readonly TaskRow[];
  readonly isReady: boolean;
}

/**
 * Subscribes to the Workspace's local Tasks & statuses collections and returns filtered,
 * category-grouped, priority-sorted, and searched Tasks synchronously without spinners.
 */
export function useFilteredWorkspaceTasks(
  session: WorkspaceSyncSession,
  options: UseFilteredWorkspaceTasksOptions = {},
): UseFilteredWorkspaceTasksResult {
  const { items: tasks, isReady: tasksReady } = useWorkspaceTasks(session);
  const { items: statuses, isReady: statusesReady } = useWorkspaceTaskStatuses(session);
  const {
    ordering,
    currentAccountId,
    filters,
    labelIndex,
    countLabelOptions,
    search,
    list,
    now,
    includeEmptyOpenGroups,
  } = options;
  const hideSubTasks = list?.subTasks === "hidden";
  const queried = useMemo(
    () =>
      queryTasks({
        tasks,
        statuses,
        ordering,
        currentAccountId,
        filters,
        labelIndex,
        countLabelOptions,
        search,
        list: hideSubTasks ? { subTasks: "hidden" } : undefined,
        now,
        includeEmptyOpenGroups,
      }),
    [
      tasks,
      statuses,
      ordering,
      currentAccountId,
      filters,
      labelIndex,
      countLabelOptions,
      search,
      hideSubTasks,
      now,
      includeEmptyOpenGroups,
    ],
  );
  const groups = useMemo(
    () =>
      list && !hideSubTasks
        ? queried.groups.map((group) => ({
            ...group,
            listRows: buildTaskListRows(group.tasks, list),
          }))
        : queried.groups,
    [queried.groups, list, hideSubTasks],
  );
  return { ...queried, groups, tasks, statuses, isReady: tasksReady && statusesReady };
}
