import type { TaskOrdering } from "@sigo/tasks/contract";
import type { WorkspaceMember, WorkspaceProject } from "@sigo/workspaces/contract";

import { useExpandedClosedTaskGroups, useTaskBoardColumns } from "./task-board-projection.ts";
import type { useTaskGrouping } from "./task-display-preferences.ts";
import type { WorkspaceTaskLabels } from "./task-label-controls.tsx";
import { useTaskLabelSections } from "./task-label-grouping.ts";
import type { TaskLayout } from "./task-list-toolbar.tsx";
import type { useTaskListQuery } from "./use-task-list-query.ts";
import { useTaskListRows } from "./use-task-list-rows.ts";

export function useTaskListProjection({
  filtered,
  preferences,
  ordering,
  layout,
  labels,
  members,
  currentAccountId,
  projectsById,
  closedOverrides,
  onlyClosed,
  isProjectList,
  hasFilters,
  selectedTaskId,
}: {
  filtered: ReturnType<typeof useTaskListQuery>;
  preferences: ReturnType<typeof useTaskGrouping>;
  ordering: TaskOrdering;
  layout: TaskLayout;
  labels: WorkspaceTaskLabels;
  members: readonly WorkspaceMember[];
  currentAccountId: string | null;
  projectsById: ReadonlyMap<string, WorkspaceProject>;
  closedOverrides: ReadonlyMap<string, boolean>;
  onlyClosed: boolean;
  isProjectList: boolean;
  hasFilters: boolean;
  selectedTaskId: string | null;
}) {
  const { grouping, labelGroup, groupByLabel, showCompleted, showEmptyColumns } = preferences;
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
  const columns = useTaskBoardColumns({
    groups: filtered.groups,
    grouping,
    statuses: filtered.statuses,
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
  const rows = useTaskListRows({
    groups: filtered.groups,
    grouping,
    columns,
    ordering,
    labelSections,
    isProjectList,
    hasFilters,
    expandedClosed,
    projectsById,
    selectedTaskId,
    members,
  });
  return { columns, menuColumns, rows };
}
