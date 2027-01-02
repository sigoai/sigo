import type { SubTaskDisplayMode, TaskOrdering } from "@sigo/tasks/contract";
import type { WorkspaceProject } from "@sigo/workspaces/contract";

import type { TaskBoardColumn } from "./task-board-projection.ts";
import type { TaskLabelSection } from "./task-label-grouping.ts";
import {
  flattenGroups,
  flattenLabelSections,
  flattenProjects,
  flattenPropertyColumns,
  type VirtualListItem,
} from "./task-list-items.ts";
import type { FoundTasks } from "./use-task-find-query.ts";

// What a List and a Kanban show while `Find in view` has a text: the groups and columns of the View with only the
// found Tasks in them, in the same order, and each with the number of Tasks that the View has there.

/** Keeps every column of the View. One that holds only finished Tasks, which the View hides, is there for a result. */
export function foundBoardColumns(
  columns: readonly TaskBoardColumn[],
  found: FoundTasks,
  isHidden: (column: TaskBoardColumn) => boolean,
): TaskBoardColumn[] {
  return columns.flatMap((column) => {
    const tasks = column.tasks.filter(({ id }) => found.ids.has(id));
    if (tasks.length === 0 && isHidden(column)) return [];
    return [{ ...column, tasks, viewCount: column.tasks.length }];
  });
}

type FoundListGrouping =
  | { readonly kind: "sections"; readonly sections: readonly TaskLabelSection[] }
  | {
      readonly kind: "columns";
      readonly columns: readonly TaskBoardColumn[];
      readonly subTasks: SubTaskDisplayMode;
    }
  | {
      readonly kind: "projects";
      readonly projects: ReadonlyMap<string, WorkspaceProject>;
      /** The View shows its finished Tasks below the Projects. */
      readonly closedApart: boolean;
      readonly viewItems: readonly VirtualListItem[];
    }
  | { readonly kind: "statuses" };

/** The rows of a List. Every group with a result is open, and the others are left out. */
export function foundListItems(
  found: FoundTasks,
  grouping: FoundListGrouping,
  ordering: TaskOrdering,
): VirtualListItem[] {
  return groupedItems(found, grouping, ordering).map((item): VirtualListItem => {
    if (item.kind === "closed-header" || item.kind === "open-header")
      return { kind: "open-header", group: item.group, viewCount: item.group.viewCount };
    if (item.kind !== "task") return item;
    // A parent cannot be folded meanwhile, so it has no button for that.
    const { expanded: _expanded, ...row } = item;
    return Object.assign(row, { inDescription: found.inDescription.has(item.task.id) });
  });
}

function groupedItems(
  found: FoundTasks,
  grouping: FoundListGrouping,
  ordering: TaskOrdering,
): VirtualListItem[] {
  const everyGroup = new Set(found.groups.map(({ statusId }) => statusId));
  switch (grouping.kind) {
    case "sections":
      return flattenLabelSections(
        grouping.sections.flatMap((section) => {
          const tasks = section.tasks.filter(({ id }) => found.ids.has(id));
          return tasks.length ? [{ ...section, tasks, viewCount: section.tasks.length }] : [];
        }),
      );
    case "columns":
      return flattenPropertyColumns(
        foundBoardColumns(grouping.columns, found, () => true),
        ordering,
        { subTasks: grouping.subTasks },
      );
    case "projects": {
      const viewCounts = new Map<string | undefined, number>();
      for (const item of grouping.viewItems)
        if (item.kind === "project-header") viewCounts.set(item.project?.id, item.count);
      return flattenProjects(
        found.groups,
        grouping.projects,
        grouping.closedApart ? everyGroup : undefined,
        ordering,
      ).map((item) =>
        item.kind === "project-header"
          ? Object.assign(item, { viewCount: viewCounts.get(item.project?.id) ?? item.count })
          : item,
      );
    }
    case "statuses":
      return flattenGroups(found.groups, everyGroup);
  }
}
