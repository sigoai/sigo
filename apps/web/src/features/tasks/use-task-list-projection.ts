import {
  isCanonicalTaskStatus,
  taskStatusFilterIds,
  type TaskListFilters,
  type TaskListPresentationOptions,
  type TaskOrdering,
  type TaskViewLayout,
} from "@sigo/tasks/contract";
import type { WorkspaceMember, WorkspaceProject } from "@sigo/workspaces/contract";

import {
  projectTaskBoardLanes,
  useExpandedClosedTaskGroups,
  useTaskBoardColumns,
} from "./task-board-projection.ts";
import type { TaskGroupingPreferences } from "./task-display-preferences.ts";
import { foundBoardColumns } from "./task-find-projection.ts";
import type { WorkspaceTaskLabels } from "./task-label-controls.tsx";
import { useTaskLabelSections } from "./task-label-grouping.ts";
import type { FoundTasks } from "./use-task-find-query.ts";
import type { useTaskListQuery } from "./use-task-list-query.ts";
import { useTaskListRows } from "./use-task-list-rows.ts";

export function useTaskListProjection({
  filtered,
  preferences,
  filters,
  ordering,
  presentation,
  layout,
  labels,
  members,
  currentAccountId,
  projectsById,
  closedOverrides,
  onlyClosed,
  isProjectList,
  hasFilters,
  found,
}: {
  filtered: ReturnType<typeof useTaskListQuery>;
  preferences: TaskGroupingPreferences;
  filters: TaskListFilters;
  ordering: TaskOrdering;
  presentation: TaskListPresentationOptions;
  layout: TaskViewLayout;
  labels: WorkspaceTaskLabels;
  members: readonly WorkspaceMember[];
  currentAccountId: string | null;
  projectsById: ReadonlyMap<string, WorkspaceProject>;
  closedOverrides: ReadonlyMap<string, boolean>;
  onlyClosed: boolean;
  isProjectList: boolean;
  hasFilters: boolean;
  found: FoundTasks | undefined;
}) {
  const { grouping, swimlanes, labelGroup, groupByLabel, showEmptyColumns } = preferences;
  // Finished Tasks are found too, also where the View leaves them out.
  const showCompleted = preferences.showCompleted || found !== undefined;
  const expandedClosed = useExpandedClosedTaskGroups(filtered.groups, closedOverrides, onlyClosed);
  const labelSections = useTaskLabelSections(
    filtered.groups,
    labels,
    labelGroup,
    groupByLabel && layout === "list",
    showCompleted,
    false,
    ordering,
  );
  // A status that is filtered out has no column, not an empty one.
  const shownStatusIds = taskStatusFilterIds(filters, filtered.statuses);
  const viewColumns = useTaskBoardColumns({
    groups: filtered.groups,
    grouping,
    statuses: shownStatusIds?.length
      ? filtered.statuses.filter(
          (status) => !isCanonicalTaskStatus(status) || shownStatusIds.includes(status.id),
        )
      : filtered.statuses,
    members,
    currentAccountId,
    projects: projectsById,
    labels,
    showCompleted,
    showEmptyColumns: layout === "kanban" && showEmptyColumns,
    ordering,
  });
  const menuColumns = useTaskBoardColumns({
    groups: filtered.groups,
    grouping,
    statuses: filtered.statuses,
    members,
    currentAccountId,
    projects: projectsById,
    labels,
    showCompleted,
    showEmptyColumns: true,
    ordering,
  });
  const laneGroups = useTaskBoardColumns({
    groups: filtered.groups,
    grouping: layout === "kanban" ? swimlanes : null,
    statuses: filtered.statuses,
    members,
    currentAccountId,
    projects: projectsById,
    labels,
    showCompleted,
    showEmptyColumns: true,
    ordering,
  });
  const closedIds =
    found && !preferences.showCompleted
      ? new Set(
          filtered.groups.flatMap(({ isClosed, tasks }) =>
            isClosed ? tasks.map(({ id }) => id) : [],
          ),
        )
      : undefined;
  const columns = found
    ? foundBoardColumns(
        viewColumns,
        found,
        ({ group, tasks }) =>
          !showEmptyColumns &&
          group.dimension.startsWith("label") &&
          tasks.every(({ id }) => closedIds?.has(id)),
      )
    : viewColumns;
  const shownLanes = found ? foundBoardColumns(laneGroups, found, () => false) : laneGroups;
  const lanes =
    layout === "kanban" && swimlanes
      ? projectTaskBoardLanes(columns, shownLanes, menuColumns)
      : undefined;
  const rows = useTaskListRows({
    groups: filtered.groups,
    grouping,
    columns: viewColumns,
    ordering,
    presentation,
    labelSections,
    isProjectList,
    hasFilters,
    expandedClosed,
    projectsById,
    members,
    found,
  });
  return { columns, menuColumns, lanes, rows };
}
