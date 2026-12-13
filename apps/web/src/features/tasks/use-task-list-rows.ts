import type { TaskListFilters, TaskStatusCategory, TaskStatusRow } from "@sigo/tasks/contract";
import type { WorkspaceProject } from "@sigo/workspaces/contract";

import { flattenGroups, flattenProjects, type VirtualListItem } from "./task-list-items.ts";
import type { TaskGrouping } from "./task-list-toolbar.tsx";

export function useTaskListRows({
  groups,
  statuses,
  grouping,
  isProjectList,
  expandedClosed,
  projectsById,
  selectedTaskId,
  members,
}: {
  readonly groups: Parameters<typeof flattenGroups>[0];
  readonly statuses: readonly TaskStatusRow[];
  readonly grouping: TaskGrouping;
  readonly isProjectList: boolean;
  readonly expandedClosed: ReadonlySet<TaskStatusCategory>;
  readonly projectsById: ReadonlyMap<string, WorkspaceProject>;
  readonly selectedTaskId: string | null;
  readonly members: readonly { readonly accountId: string; readonly name: string }[];
}) {
  const flatItems: VirtualListItem[] =
    grouping === "project" && !isProjectList
      ? flattenProjects(groups, projectsById)
      : flattenGroups(groups, expandedClosed, isProjectList ? statuses : undefined);

  const visibleTaskIds: string[] = [];
  const visibleTaskIdSet = new Set<string>();
  for (const item of flatItems) {
    if (item.kind === "task") {
      visibleTaskIds.push(item.task.id);
      visibleTaskIdSet.add(item.task.id);
    }
  }

  const activeTaskId =
    selectedTaskId && visibleTaskIdSet.has(selectedTaskId)
      ? selectedTaskId
      : (visibleTaskIds[0] ?? null);
  const memberNameById = new Map<string, string>();
  for (const member of members) {
    memberNameById.set(member.accountId, member.name);
  }

  const openTaskCount = groups
    .filter((group) => !group.isClosed)
    .reduce((sum, group) => sum + group.count, 0);

  return { flatItems, visibleTaskIds, activeTaskId, memberNameById, openTaskCount };
}

export type TaskListFiltersForHook = TaskListFilters;
