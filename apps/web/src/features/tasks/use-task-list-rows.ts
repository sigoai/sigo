import type {
  TaskListFilters,
  TaskOrdering,
  TaskListPresentationOptions,
} from "@sigo/tasks/contract";
import type { WorkspaceProject } from "@sigo/workspaces/contract";
import { useMemo } from "react";

import type { TaskBoardColumn } from "./task-board-projection.ts";
import { foundListItems } from "./task-find-projection.ts";
import type { TaskGrouping, TaskLabelSection } from "./task-label-grouping.ts";
import {
  flattenGroups,
  flattenLabelSections,
  flattenProjects,
  flattenPropertyColumns,
  taskOccurrence,
  type VirtualListItem,
} from "./task-list-items.ts";
import type { ActiveTaskRow } from "./task-list-row-state.ts";
import { isTaskNumber, type FoundTasks } from "./use-task-find-query.ts";

export interface TaskListRowOrder {
  readonly visibleTaskIds: readonly string[];
  readonly visibleOccurrences: readonly string[];
  readonly idsByOccurrence: ReadonlyMap<string, string>;
}

const rowOrders = new WeakMap<readonly VirtualListItem[], TaskListRowOrder>();

function taskListRowOrder(items: readonly VirtualListItem[]): TaskListRowOrder {
  const existing = rowOrders.get(items);
  if (existing) return existing;
  const visibleTaskIds: string[] = [];
  const visibleOccurrences: string[] = [];
  const idsByOccurrence = new Map<string, string>();
  for (const item of items) {
    if (item.kind !== "task") continue;
    visibleTaskIds.push(item.task.id);
    const occurrence = taskOccurrence(item);
    visibleOccurrences.push(occurrence);
    idsByOccurrence.set(occurrence, item.task.id);
  }
  const order = { visibleTaskIds, visibleOccurrences, idsByOccurrence };
  rowOrders.set(items, order);
  return order;
}

/** What the keyboard needs to know about the rows of a list. */
export function rowsInOrder(
  items: readonly VirtualListItem[],
  firstTask: VirtualListItem | undefined = items.find((item) => item.kind === "task"),
) {
  // Keyboard navigation and range selection need the full order. Rendering a fresh view only needs its first row.
  const getRowOrder = () => taskListRowOrder(items);
  /** The selected row while it is in the list, otherwise the first one. */
  const resolveActive = (selected: string | null): ActiveTaskRow | null => {
    const taskId = selected && getRowOrder().idsByOccurrence.get(selected);
    if (selected && taskId) return { occurrence: selected, taskId };
    return firstTask?.kind === "task"
      ? { occurrence: taskOccurrence(firstTask), taskId: firstTask.task.id }
      : null;
  };
  return { getRowOrder, resolveActive };
}

export function useTaskListRows({
  groups,
  grouping,
  columns,
  ordering,
  presentation,
  labelSections,
  isProjectList,
  hasFilters,
  expandedClosed,
  projectsById,
  members,
  found,
}: {
  readonly groups: Parameters<typeof flattenGroups>[0];
  readonly grouping: TaskGrouping;
  readonly columns?: readonly TaskBoardColumn[];
  readonly ordering: TaskOrdering;
  readonly presentation: TaskListPresentationOptions;
  readonly labelSections: readonly TaskLabelSection[] | undefined;
  readonly isProjectList: boolean;
  readonly hasFilters: boolean;
  readonly expandedClosed: ReadonlySet<string>;
  readonly projectsById: ReadonlyMap<string, WorkspaceProject>;
  readonly members: readonly { readonly accountId: string; readonly name: string }[];
  /** What `Find in view` shows in place of the View. */
  readonly found: FoundTasks | undefined;
}) {
  // TanStack Virtual needs stable row data across focus updates to reuse its measurements.
  const { flatItems, firstTask } = useMemo(() => {
    const flatItems: VirtualListItem[] = labelSections
      ? flattenLabelSections(labelSections)
      : grouping === "project" && !isProjectList
        ? flattenProjects(groups, projectsById, hasFilters ? expandedClosed : undefined, ordering)
        : columns && (grouping === "priority" || grouping === "assignee")
          ? flattenPropertyColumns(columns, ordering, presentation)
          : flattenGroups(groups, expandedClosed);
    return { flatItems, firstTask: flatItems.find((item) => item.kind === "task") };
  }, [
    groups,
    grouping,
    columns,
    ordering,
    presentation,
    labelSections,
    isProjectList,
    hasFilters,
    expandedClosed,
    projectsById,
  ]);

  // Each letter makes new rows, and nothing else may: TanStack Virtual measures new ones again.
  const foundRows = useMemo(() => {
    if (!found) return undefined;
    const items = foundListItems(
      found,
      labelSections
        ? { kind: "sections", sections: labelSections }
        : grouping === "project" && !isProjectList
          ? {
              kind: "projects",
              projects: projectsById,
              closedApart: hasFilters,
              viewItems: flatItems,
            }
          : columns && (grouping === "priority" || grouping === "assignee")
            ? { kind: "columns", columns, subTasks: presentation.subTasks }
            : { kind: "statuses" },
      ordering,
    );
    return {
      flatItems: items,
      firstTask:
        items.find((item) => item.kind === "task" && isTaskNumber(found.text, item.task)) ??
        items.find((item) => item.kind === "task"),
    };
  }, [
    found,
    labelSections,
    grouping,
    isProjectList,
    projectsById,
    hasFilters,
    flatItems,
    columns,
    presentation.subTasks,
    ordering,
  ]);
  const shown = foundRows ?? { flatItems, firstTask };

  const { getRowOrder, resolveActive } = rowsInOrder(shown.flatItems, shown.firstTask);
  const memberNameById = new Map<string, string>();
  for (const member of members) {
    memberNameById.set(member.accountId, member.name);
  }

  return { flatItems: shown.flatItems, getRowOrder, resolveActive, memberNameById };
}

export type TaskListFiltersForHook = TaskListFilters;
