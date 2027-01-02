import type { TaskCategoryGroup, TaskRow } from "@sigo/tasks/contract";
import { useEffect, useEffectEvent, useState, type MouseEvent } from "react";

import type { TaskListRowOrder } from "./use-task-list-rows.ts";

export interface TaskSelectionToggle {
  readonly checked: boolean | "indeterminate";
  readonly toggle: (range: boolean) => void;
}

interface Selection {
  readonly ids: ReadonlySet<string>;
  readonly occurrences: ReadonlyMap<string, string>;
  readonly anchor: string | null;
}

const emptySelection: Selection = { ids: new Set(), occurrences: new Map(), anchor: null };

export function useTaskListSelection(
  enabled: boolean,
  groups: readonly TaskCategoryGroup[],
  getRowOrder: () => TaskListRowOrder,
  eligibleIds?: ReadonlySet<string>,
) {
  const [selection, setSelection] = useState(emptySelection);
  const tasks = new Map<string, TaskRow>();
  const hasSelection = enabled && selection.ids.size > 0;
  if (hasSelection) {
    for (const group of groups) {
      for (const task of group.tasks) {
        if (selection.ids.has(task.id) && (!eligibleIds || eligibleIds.has(task.id)))
          tasks.set(task.id, task);
      }
      if (tasks.size === selection.ids.size) break;
    }
  }
  const ids = hasSelection
    ? new Set([...selection.ids].filter((id) => tasks.has(id)))
    : emptySelection.ids;
  if (ids.size !== selection.ids.size)
    setSelection({
      ...selection,
      ids,
      occurrences: new Map([...selection.occurrences].filter(([id]) => ids.has(id))),
    });

  function select(
    targets: readonly string[],
    checked: boolean,
    anchor: string | null,
    targetOccurrences: readonly string[] = targets,
  ) {
    const next = new Set(ids);
    const occurrences = new Map(selection.occurrences);
    for (const [index, id] of targets.entries()) {
      if (checked) {
        next.add(id);
        if (!occurrences.has(id)) occurrences.set(id, targetOccurrences[index] ?? id);
      } else {
        next.delete(id);
        occurrences.delete(id);
      }
    }
    setSelection({ ids: next, occurrences, anchor });
  }

  function toggleRow(
    id: string,
    range: boolean,
    occurrence: string = id,
    visibleOrder?: TaskListRowOrder,
  ) {
    let targets: readonly string[] = [id];
    let occurrences: readonly string[] = [occurrence];
    if (range && selection.anchor !== null) {
      const { visibleTaskIds, visibleOccurrences } = visibleOrder ?? getRowOrder();
      const start = visibleOccurrences.indexOf(selection.anchor);
      const end = visibleOccurrences.indexOf(occurrence);
      if (start >= 0 && end >= 0) {
        targets = visibleTaskIds.slice(Math.min(start, end), Math.max(start, end) + 1);
        occurrences = visibleOccurrences.slice(Math.min(start, end), Math.max(start, end) + 1);
      }
    }
    select(targets, !ids.has(id), occurrence, occurrences);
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
    occurrences: selection.occurrences,
    selected,
    toggleRow,
    groupToggle,
    /** Drops what is not in `visible`. */
    keep(visible: ReadonlySet<string>) {
      if ([...ids].some((id) => !visible.has(id)))
        setSelection({
          ids: new Set([...ids].filter((id) => visible.has(id))),
          occurrences: new Map([...selection.occurrences].filter(([id]) => visible.has(id))),
          anchor: null,
        });
    },
    clear: () => setSelection(emptySelection),
  };
}

/** The groups that `Find in view` opened fold again after it, and nobody may change Tasks that are out of sight. */
export function useVisibleSelectionAfterFind(
  selection: ReturnType<typeof useTaskListSelection>,
  isFinding: boolean,
  layout: "list" | "kanban",
  getRowOrder: () => TaskListRowOrder,
): void {
  const keepVisible = useEffectEvent(() => {
    if (layout === "list") selection.keep(new Set(getRowOrder().visibleTaskIds));
  });
  useEffect(() => {
    if (!isFinding) keepVisible();
  }, [isFinding]);
}

/** Takes a click with Shift on a row for the selection, unless it is on one of its buttons. */
export function selectsRange(event: MouseEvent<HTMLElement>): boolean {
  if (
    !event.shiftKey ||
    !(event.target instanceof Element) ||
    !event.currentTarget.contains(event.target) ||
    event.target.closest("button, [role=button], [role=checkbox]")
  )
    return false;
  event.preventDefault();
  event.stopPropagation();
  return true;
}
