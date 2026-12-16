import type { TaskCategoryGroup, TaskRow } from "@sigo/tasks/contract";
import { useState } from "react";

import type { TaskListRowOrder } from "./use-task-list-rows.ts";

export interface TaskSelectionToggle {
  readonly checked: boolean | "indeterminate";
  readonly toggle: (range: boolean) => void;
}

interface Selection {
  readonly ids: ReadonlySet<string>;
  readonly anchor: string | null;
}

const emptySelection: Selection = { ids: new Set(), anchor: null };

export function useTaskListSelection(
  enabled: boolean,
  groups: readonly TaskCategoryGroup[],
  getRowOrder: () => TaskListRowOrder,
) {
  const [selection, setSelection] = useState(emptySelection);
  const tasks = new Map<string, TaskRow>();
  const hasSelection = enabled && selection.ids.size > 0;
  if (hasSelection) {
    for (const group of groups) {
      for (const task of group.tasks) {
        if (selection.ids.has(task.id)) tasks.set(task.id, task);
      }
      if (tasks.size === selection.ids.size) break;
    }
  }
  const ids = hasSelection
    ? new Set([...selection.ids].filter((id) => tasks.has(id)))
    : emptySelection.ids;
  if (ids.size !== selection.ids.size) setSelection({ ...selection, ids });

  function select(targets: readonly string[], checked: boolean, anchor: string | null) {
    const next = new Set(ids);
    for (const id of targets) {
      if (checked) next.add(id);
      else next.delete(id);
    }
    setSelection({ ids: next, anchor });
  }

  function toggleRow(id: string, range: boolean, occurrence: string = id) {
    let targets: readonly string[] = [id];
    if (range && selection.anchor !== null) {
      const { visibleTaskIds, visibleOccurrences } = getRowOrder();
      const start = visibleOccurrences.indexOf(selection.anchor);
      const end = visibleOccurrences.indexOf(occurrence);
      if (start >= 0 && end >= 0) {
        targets = visibleTaskIds.slice(Math.min(start, end), Math.max(start, end) + 1);
      }
    }
    select(targets, !ids.has(id), occurrence);
  }

  function groupToggle(targets: readonly string[]): TaskSelectionToggle {
    let count = 0;
    if (ids.size > 0) {
      for (const id of targets) if (ids.has(id)) count += 1;
    }
    const all = count > 0 && count === targets.length;
    return {
      checked: all || (count > 0 ? "indeterminate" : false),
      toggle: () => select(targets, !all, null),
    };
  }

  const selected = [...ids].flatMap((id) => {
    const task = tasks.get(id);
    return task ? [task] : [];
  });

  return {
    enabled,
    ids,
    selected,
    toggleRow,
    groupToggle,
    clear: () => setSelection(emptySelection),
  };
}
