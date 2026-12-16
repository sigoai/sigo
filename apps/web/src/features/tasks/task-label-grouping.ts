import {
  buildTaskLabelIndex,
  compareGroupedTaskLabels,
  type TaskCategoryGroup,
  type TaskLabelGroupRow,
  type TaskLabelRow,
  type TaskRow,
} from "@sigo/tasks/contract";
import { useMemo } from "react";

import type { WorkspaceTaskLabels } from "./task-label-controls.tsx";

export type TaskGrouping = "status" | "project" | "label" | `label-group:${string}`;

export function labelGroupingValue(group: TaskLabelGroupRow): TaskGrouping {
  return `label-group:${group.id}`;
}

export interface TaskLabelSection {
  readonly label: TaskLabelRow | null;
  readonly name: string;
  readonly note: string | undefined;
  readonly tasks: readonly TaskRow[];
}

function groupTasksByLabel(
  groups: readonly TaskCategoryGroup[],
  vocabulary: WorkspaceTaskLabels["vocabulary"],
  labelGroups: WorkspaceTaskLabels["groups"],
  scope: TaskLabelGroupRow | undefined,
  showCompleted: boolean,
  includeEmpty: boolean,
): TaskLabelSection[] {
  const index = buildTaskLabelIndex(vocabulary);
  const buckets = new Map<string | null, TaskRow[]>();
  function add(labelId: string | null, task: TaskRow) {
    const bucket = buckets.get(labelId);
    if (bucket) bucket.push(task);
    else buckets.set(labelId, [task]);
  }
  // Match each Task once per resolved label. Merged references can resolve to the same label.
  const assigned = new Set<string>();
  for (const group of groups) {
    if (group.isClosed && !showCompleted) continue;
    for (const task of group.tasks) {
      assigned.clear();
      for (const id of task.labelIds) {
        const label = index.get(id);
        if (label && (!scope || label.groupId === scope.id) && !assigned.has(label.id)) {
          assigned.add(label.id);
          add(label.id, task);
        }
      }
      if (assigned.size === 0) add(null, task);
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
    tasks: buckets.get(label.id) ?? [],
  }));
  const bare = buckets.get(null);
  if (bare || includeEmpty) {
    sections.push({
      label: null,
      name: scope ? "No " + scope.name : "No labels",
      note: undefined,
      tasks: bare ?? [],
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
) {
  return useMemo(
    () =>
      enabled
        ? groupTasksByLabel(groups, vocabulary, labelGroups, scope, showCompleted, includeEmpty)
        : undefined,
    [groups, vocabulary, labelGroups, scope, enabled, showCompleted, includeEmpty],
  );
}
