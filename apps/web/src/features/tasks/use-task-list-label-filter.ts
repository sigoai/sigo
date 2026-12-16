import {
  buildTaskLabelIndex,
  EMPTY_TASK_LABEL_FILTER,
  normalizeTaskLabelFilter,
  type TaskLabelFilter,
  type TaskLabelGroupRow,
  type TaskLabelRow,
} from "@sigo/tasks/contract";
import { useEffect, useMemo, useState } from "react";

import { useSavedTaskLabelFilter } from "./task-display-preferences.ts";
import type { WorkspaceTaskLabels } from "./task-label-controls.tsx";

export function useTaskListLabelFilter({
  accountId,
  workspaceId,
  projectId,
  linkedLabelId,
  labels,
}: {
  readonly accountId: string | null | undefined;
  readonly workspaceId: string;
  readonly projectId: string | undefined;
  readonly linkedLabelId: string | undefined;
  readonly labels: WorkspaceTaskLabels;
}) {
  const [open, setOpen] = useState(false);
  const { value, setValue } = useSavedTaskLabelFilter(accountId, workspaceId, projectId);
  const needsIndex =
    open ||
    linkedLabelId !== undefined ||
    value.any.length + value.all.length + value.none.length > 0;
  // useFilteredWorkspaceTasks keys its collection selector on this canonical index.
  const index = useMemo(
    () =>
      needsIndex && labels.isReady
        ? buildTaskLabelIndex(labels.vocabulary, labels.groups)
        : undefined,
    [needsIndex, labels.isReady, labels.vocabulary, labels.groups],
  );
  // Retain the stored selection projection as the toolbar and virtual rows update.
  const normalized = useMemo(() => index && normalizeTaskLabelFilter(value, index), [index, value]);
  useEffect(() => {
    if (
      linkedLabelId === undefined &&
      normalized &&
      JSON.stringify(normalized) !== JSON.stringify(value)
    ) {
      setValue(normalized);
    }
  }, [linkedLabelId, normalized, setValue, value]);
  const linked =
    index && linkedLabelId !== undefined
      ? normalizeTaskLabelFilter({ ...EMPTY_TASK_LABEL_FILTER, any: [linkedLabelId] }, index)
      : undefined;
  return {
    filter: linked ?? normalized ?? EMPTY_TASK_LABEL_FILTER,
    index,
    save: setValue,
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
