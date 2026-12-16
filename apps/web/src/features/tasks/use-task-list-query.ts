import {
  selectSubTaskProgress,
  type TaskListFilters,
  type TaskListScope,
  type TaskRow,
} from "@sigo/tasks/contract";
import { useFilteredWorkspaceTasks } from "@sigo/tasks/headless";
import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { sortWorkspaceProjects } from "@sigo/workspaces/contract";
import { useMemo } from "react";

import {
  isActiveProject,
  useWorkspaceProjects,
} from "../workspaces/projects/workspace-projects.ts";
import type { useTaskDisplayPreferences } from "./task-display-preferences.ts";
import type { TaskLayout } from "./task-list-toolbar.tsx";
import type { useTaskListLabelFilter } from "./use-task-list-label-filter.ts";

export function useTaskListQuery(
  session: WorkspaceSyncSession,
  {
    scope,
    groupByLabel,
    layout,
    display,
    currentAccountId,
    labelState,
    filters,
    projectId,
    now,
  }: {
    readonly scope: TaskListScope;
    readonly groupByLabel: boolean;
    readonly layout: TaskLayout;
    readonly display: ReturnType<typeof useTaskDisplayPreferences>;
    readonly currentAccountId: string | null;
    readonly labelState: ReturnType<typeof useTaskListLabelFilter>;
    readonly filters: TaskListFilters;
    readonly projectId: string | undefined;
    readonly now: number;
  },
) {
  const { subTasks, collapsedTaskIds } = display;
  const list = useMemo(
    () =>
      groupByLabel
        ? undefined
        : {
            subTasks: layout === "kanban" && subTasks === "nested" ? ("flat" as const) : subTasks,
            collapsedTaskIds,
          },
    [groupByLabel, layout, subTasks, collapsedTaskIds],
  );
  const queryFilters = useMemo(
    () => ({ ...filters, projectIds: projectId ? [projectId] : undefined }),
    [filters, projectId],
  );
  const filtered = useFilteredWorkspaceTasks(session, {
    scope,
    list,
    currentAccountId,
    labelIndex: labelState.index,
    countLabelOptions: labelState.open,
    filters: queryFilters,
    now,
  });
  const { tasks, statuses } = filtered;
  const tasksById = useMemo(() => {
    const result = new Map<string, TaskRow>();
    for (const task of tasks) if (task.deletedAt === null) result.set(task.id, task);
    return result;
  }, [tasks]);
  const progressByParent = useMemo(() => selectSubTaskProgress(tasks, statuses), [tasks, statuses]);
  const statusById = useMemo(
    () => new Map(statuses.map((status) => [status.id, status])),
    [statuses],
  );
  return { ...filtered, tasksById, progressByParent, statusById };
}

export function useTaskListProjects(session: WorkspaceSyncSession, filter: string | undefined) {
  const { items } = useWorkspaceProjects(session);
  const projects = useMemo(() => sortWorkspaceProjects(items.filter(isActiveProject)), [items]);
  const projectsById = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects],
  );
  const filterId = filter && projectsById.has(filter) ? filter : undefined;
  return { projects, projectsById, filterId };
}
