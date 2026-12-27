import {
  buildTaskLabelIndex,
  EMPTY_TASK_LABEL_FILTER,
  normalizeTaskLabelFilter,
  requiresMissingTaskLabel,
  type TaskLabelFilter,
  type TaskLabelGroupRow,
  type TaskLabelRow,
} from "@sigo/tasks/contract";
import { useMemo, useState } from "react";

import type { WorkspaceTaskLabels } from "./task-label-controls.tsx";

/** The label filter of a View as the toolbar shows it, and the index that Tasks are matched with. */
export function useTaskListLabelFilter(
  stored: TaskLabelFilter | undefined,
  labels: WorkspaceTaskLabels,
) {
  const value = stored ?? EMPTY_TASK_LABEL_FILTER;
  const [open, setOpen] = useState(false);
  const needsIndex = open || value.any.length + value.all.length + value.none.length > 0;
  // useFilteredWorkspaceTasks keys its collection selector on this canonical index.
  const index = useMemo(
    () =>
      needsIndex && labels.isReady
        ? buildTaskLabelIndex(labels.vocabulary, labels.groups)
        : undefined,
    [needsIndex, labels.isReady, labels.vocabulary, labels.groups],
  );
  return {
    /** Merged labels show as the one they became; a deleted one stays, since the View asks for it. */
    filter: index ? normalizeTaskLabelFilter(value, index, true) : value,
    missing: index !== undefined && requiresMissingTaskLabel(value, index),
    index,
    open,
    setOpen,
  };
}

export function closedTaskFilterMessage(
  filter: TaskLabelFilter,
  labels: ReadonlyMap<string, TaskLabelRow>,
  groups: ReadonlyMap<string, TaskLabelGroupRow>,
): string {
  const id =
    filter.any.length === 1 && filter.all.length + filter.none.length === 0
      ? filter.any[0]
      : undefined;
  const label = typeof id === "string" ? labels.get(id) : id ? groups.get(id.groupId) : undefined;
  return label
    ? "No open Task has " + label.name + ". These are completed or canceled."
    : "No open Tasks match these filters. These are completed or canceled.";
}
