import {
  selectSubTaskProgress,
  type TaskListFilters,
  type TaskOrdering,
  type TaskRow,
  type TaskViewDefinition,
  type TaskViewLayout,
} from "@sigo/tasks/contract";
import { useFilteredWorkspaceTasks } from "@sigo/tasks/headless";
import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { sortWorkspaceProjects } from "@sigo/workspaces/contract";
import { useMemo } from "react";

import {
  isActiveProject,
  useWorkspaceProjects,
} from "../workspaces/projects/workspace-projects.ts";
import { useWaitingTasks } from "./task-waiting.tsx";
import type { useTaskListLabelFilter } from "./use-task-list-label-filter.ts";

/** The filters of the View, in the one Project that the page belongs to. */
export function useListFilters(
  filters: TaskListFilters,
  fixedProjectId: string | undefined,
): TaskListFilters {
  // The filtered collection reads filter identity to retain its projection on row focus.
  return useMemo(
    () => (fixedProjectId === undefined ? filters : { ...filters, projectIds: [fixedProjectId] }),
    [filters, fixedProjectId],
  );
}

export function useTaskListQuery(
  session: WorkspaceSyncSession,
  {
    ordering,
    groupByLabel,
    layout,
    subTasks,
    collapsedTaskIds,
    currentAccountId,
    labelState,
    filters,
    now,
  }: {
    readonly ordering: TaskOrdering;
    readonly groupByLabel: boolean;
    readonly layout: TaskViewLayout;
    readonly subTasks: TaskViewDefinition["subTasks"];
    readonly collapsedTaskIds: ReadonlySet<string>;
    readonly currentAccountId: string | null;
    readonly labelState: ReturnType<typeof useTaskListLabelFilter>;
    readonly filters: TaskListFilters;
    readonly now: number;
  },
) {
  // useFilteredWorkspaceTasks keys the collection selector on the list and filter inputs.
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
  const filtered = useFilteredWorkspaceTasks(session, {
    ordering,
    list,
    currentAccountId,
    labelIndex: labelState.index,
    countLabelOptions: labelState.open,
    filters,
    now,
  });
  const { tasks, statuses } = filtered;
  // Both projections scan the cached replica (10,000 Tasks in the acceptance fixture).
  const tasksById = useMemo(() => {
    const result = new Map<string, TaskRow>();
    for (const task of tasks) if (task.deletedAt === null) result.set(task.id, task);
    return result;
  }, [tasks]);
  const progressByParent = useMemo(() => selectSubTaskProgress(tasks, statuses), [tasks, statuses]);
  const waitingByTask = useWaitingTasks(session, tasks, statuses);
  const statusById = new Map(statuses.map((status) => [status.id, status]));
  return { ...filtered, tasksById, progressByParent, waitingByTask, statusById };
}

export function useTaskListProjects(session: WorkspaceSyncSession) {
  const { items } = useWorkspaceProjects(session);
  // The projects index is an identity dependency of the flattened virtual Task rows.
  const projects = useMemo(() => sortWorkspaceProjects(items.filter(isActiveProject)), [items]);
  const projectsById = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects],
  );
  return { projects, projectsById };
}
