import {
  buildTaskLabelIndex,
  taskLabelMembership,
  compareGroupedTaskLabels,
  compareTasksByOrdering,
  type TaskOrdering,
  type TaskCategoryGroup,
  type TaskLabelGroupRow,
  type TaskLabelRow,
  type TaskRow,
  type TaskBoardGrouping,
} from "@sigo/tasks/contract";
import { useMemo } from "react";

import type { WorkspaceTaskLabels } from "./task-label-controls.tsx";

export type TaskGrouping = TaskBoardGrouping;

export function labelGroupingValue(group: TaskLabelGroupRow): TaskGrouping {
  return `label-group:${group.id}`;
}

export interface TaskLabelSection {
  readonly label: TaskLabelRow | null;
  readonly name: string;
  readonly note: string | undefined;
  readonly tasks: readonly TaskRow[];
  /** Set while `Find in view` shows a part of them: how many Tasks the View has here. */
  readonly viewCount?: number | undefined;
}

export function groupTasksByLabel(
  groups: readonly TaskCategoryGroup[],
  vocabulary: WorkspaceTaskLabels["vocabulary"],
  labelGroups: WorkspaceTaskLabels["groups"],
  scope: TaskLabelGroupRow | undefined,
  showCompleted: boolean,
  includeEmpty: boolean,
  ordering: TaskOrdering,
): TaskLabelSection[] {
  const index = buildTaskLabelIndex(vocabulary);
  const buckets = new Map<string | null, TaskRow[]>();
  function add(labelId: string | null, task: TaskRow) {
    const bucket = buckets.get(labelId);
    if (bucket) bucket.push(task);
    else buckets.set(labelId, [task]);
  }
  for (const group of groups) {
    if (group.isClosed && !showCompleted) continue;
    for (const task of group.tasks) {
      const ids = task.labelIds;
      // A single reference can use the same canonical index without allocating a membership set.
      const only = ids.length === 1 ? index.get(ids[0] ?? "") : undefined;
      if (ids.length === 1) {
        add(only && (!scope || only.groupId === scope.id) ? only.id : null, task);
        continue;
      }
      let assigned = false;
      for (const id of taskLabelMembership(ids, index)) {
        if (typeof id !== "string" || (scope && index.get(id)?.groupId !== scope.id)) continue;
        add(id, task);
        assigned = true;
      }
      if (!assigned) add(null, task);
    }
  }

  const ordered = vocabulary
    .filter(
      (label) =>
        label.deletedAt === null &&
        label.mergedIntoId === null &&
        (!scope || label.groupId === scope.id) &&
        (buckets.has(label.id) || (includeEmpty && label.archivedAt === null)),
    )
    .sort((left, right) => compareGroupedTaskLabels(left, right, labelGroups));
  const sections: TaskLabelSection[] = ordered.map((label) => ({
    label,
    name: label.name,
    note:
      label.archivedAt !== null
        ? "Archived"
        : scope || label.groupId === null
          ? undefined
          : labelGroups.get(label.groupId)?.name,
    tasks: (buckets.get(label.id) ?? []).sort((a, b) => compareTasksByOrdering(a, b, ordering)),
  }));
  const bare = buckets.get(null);
  if (bare || includeEmpty) {
    sections.push({
      label: null,
      name: scope ? "No " + scope.name : "No labels",
      note: undefined,
      tasks: (bare ?? []).sort((a, b) => compareTasksByOrdering(a, b, ordering)),
    });
  }
  return sections;
}

export function useTaskLabelSections(
  groups: readonly TaskCategoryGroup[],
  { vocabulary, groups: labelGroups }: WorkspaceTaskLabels,
  scope: TaskLabelGroupRow | undefined,
  enabled: boolean,
  showCompleted: boolean,
  includeEmpty: boolean,
  ordering: TaskOrdering = "priority",
) {
  // Retain the 10,000-Task partition across focus and scroll updates from TanStack Virtual.
  return useMemo(
    () =>
      enabled
        ? groupTasksByLabel(
            groups,
            vocabulary,
            labelGroups,
            scope,
            showCompleted,
            includeEmpty,
            ordering,
          )
        : undefined,
    [groups, vocabulary, labelGroups, scope, enabled, showCompleted, includeEmpty, ordering],
  );
}
