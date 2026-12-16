import type { TaskListFilters, TaskStatusCategory } from "@sigo/tasks/contract";
import type { WorkspaceProject } from "@sigo/workspaces/contract";
import { useMemo } from "react";

import type { TaskGrouping, TaskLabelSection } from "./task-label-grouping.ts";
import {
  flattenGroups,
  flattenLabelSections,
  flattenProjects,
  taskOccurrence,
  type VirtualListItem,
} from "./task-list-items.ts";

export function useTaskListRows({
  groups,
  grouping,
  labelSections,
  isProjectList,
  hasFilters,
  expandedClosed,
  projectsById,
  selectedTaskId,
  members,
}: {
  readonly groups: Parameters<typeof flattenGroups>[0];
  readonly grouping: TaskGrouping;
  readonly labelSections: readonly TaskLabelSection[] | undefined;
  readonly isProjectList: boolean;
  readonly hasFilters: boolean;
  readonly expandedClosed: ReadonlySet<TaskStatusCategory>;
  readonly projectsById: ReadonlyMap<string, WorkspaceProject>;
  readonly selectedTaskId: string | null;
  readonly members: readonly { readonly accountId: string; readonly name: string }[];
}) {
  const { flatItems, visibleTaskIds, visibleOccurrences, idsByOccurrence } = useMemo(() => {
    const flatItems: VirtualListItem[] = labelSections
      ? flattenLabelSections(labelSections)
      : grouping === "project" && !isProjectList
        ? flattenProjects(groups, projectsById, hasFilters ? expandedClosed : undefined)
        : flattenGroups(groups, expandedClosed);
    const visibleTaskIds: string[] = [];
    const visibleOccurrences: string[] = [];
    const idsByOccurrence = new Map<string, string>();
    for (const item of flatItems) {
      if (item.kind !== "task") continue;
      visibleTaskIds.push(item.task.id);
      const occurrence = taskOccurrence(item);
      visibleOccurrences.push(occurrence);
      idsByOccurrence.set(occurrence, item.task.id);
    }
    return { flatItems, visibleTaskIds, visibleOccurrences, idsByOccurrence };
  }, [groups, grouping, labelSections, isProjectList, hasFilters, expandedClosed, projectsById]);

  const activeTaskId =
    selectedTaskId && idsByOccurrence.has(selectedTaskId)
      ? selectedTaskId
      : (visibleOccurrences[0] ?? null);
  const memberNameById = new Map<string, string>();
  for (const member of members) {
    memberNameById.set(member.accountId, member.name);
  }

  return {
    flatItems,
    visibleTaskIds,
    visibleOccurrences,
    activeTaskId,
    idsByOccurrence,
    memberNameById,
  };
}

export type TaskListFiltersForHook = TaskListFilters;
