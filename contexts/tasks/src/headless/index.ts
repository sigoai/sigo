import {
  createFollowers,
  subjectUpdatesCollectionDescriptor,
  type FollowersState,
  createDiscussion,
  type DiscussionState,
} from "@sigo/comments/client";
import type { SubjectUpdate } from "@sigo/comments/contract";
import { useStore } from "@sigo/state/react";
import {
  useWorkspaceSyncCollection,
  type UseWorkspaceSyncCollectionResult,
  type WorkspaceSyncSession,
} from "@sigo/workspaces/headless";
import { useMemo } from "react";

import {
  createTaskDeliveries,
  type TaskDeliveriesState,
  taskRelationsCollectionDescriptor,
  taskStatusesCollectionDescriptor,
  taskViewsCollectionDescriptor,
  tasksCollectionDescriptor,
} from "../client.ts";
import {
  DEFAULT_TASK_STATUSES,
  compareTaskRelations,
  compareTaskViews,
  queryTasks,
  type QueryTasksOptions,
  type QueryTasksResult,
  type TaskListPresentationOptions,
  type TaskListFilters,
  type TaskLabelIndex,
  type TaskRelationRow,
  type TaskRow,
  type TaskSearch,
  type TaskStatusRow,
  type TaskViewRow,
} from "../contract.ts";
import { buildTaskListRows } from "../domain/task-list-rows.ts";

// This package is built without the React Compiler, so its hooks memoize by hand: a discussion keeps its open partition,
// and derived rows keep their identity for the clients that measure them.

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
  type TaskMatch,
  type TaskSearch,
  type TaskStatusReference,
} from "../contract.ts";

/** Live-updating list of Tasks in `session`, backed by `@sigo/workspaces`'s sync client. */
export function useWorkspaceTasks(
  session: WorkspaceSyncSession,
): UseWorkspaceSyncCollectionResult<TaskRow> {
  return useWorkspaceSyncCollection(session, tasksCollectionDescriptor);
}

/** Relations between the Tasks of `session` in the order in which they were set, those of deleted Tasks included. */
export function useWorkspaceTaskRelations(
  session: WorkspaceSyncSession,
): readonly TaskRelationRow[] {
  const { items } = useWorkspaceSyncCollection(session, taskRelationsCollectionDescriptor);
  return useMemo(() => items.toSorted(compareTaskRelations), [items]);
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
 * What was said about one Task, oldest thread first. The Task is open for as long as this is used, and a
 * thread that did not change stays the same object.
 */
export function useTaskDiscussion(session: WorkspaceSyncSession, taskId: string): DiscussionState {
  const discussion = useMemo(() => createDiscussion(session, taskId), [session, taskId]);
  return useStore(discussion, (state) => state);
}

/** What was delivered on one Task, the newest revision first. It is open for as long as this is used. */
export function useTaskDeliveries(
  session: WorkspaceSyncSession,
  taskId: string,
): TaskDeliveriesState {
  const deliveries = useMemo(() => createTaskDeliveries(session, taskId), [session, taskId]);
  return useStore(deliveries, (state) => state);
}

/** Who follows one Task. It is open for as long as this is used. */
export function useTaskFollowers(session: WorkspaceSyncSession, taskId: string): FollowersState {
  const followers = useMemo(
    () => createFollowers(session, { kind: "task", id: taskId }),
    [session, taskId],
  );
  return useStore(followers, (state) => state);
}

/** What is new for this person, by Task. It keeps its identity until something in it changes. */
export function useTaskUpdates(session: WorkspaceSyncSession): ReadonlyMap<string, SubjectUpdate> {
  const { items } = useWorkspaceSyncCollection(session, subjectUpdatesCollectionDescriptor);
  return useMemo(
    () =>
      new Map(
        items
          .filter((update) => update.subject.kind === "task")
          .map((update) => [update.subject.id, update]),
      ),
    [items],
  );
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
  readonly search?: TaskSearch | undefined;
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
