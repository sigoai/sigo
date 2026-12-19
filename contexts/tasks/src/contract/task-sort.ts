import { generateSortKeyBetween } from "@sigo/workspaces/contract";

import type { TaskRow } from "./tasks.ts";

export interface TaskSibling {
  readonly id: string;
  readonly subTaskOrderKey: string;
}

export function compareTaskPositions(
  a: Pick<TaskRow, "id" | "subTaskOrderKey">,
  b: Pick<TaskRow, "id" | "subTaskOrderKey">,
): number {
  const aKey = a.subTaskOrderKey ?? "";
  const bKey = b.subTaskOrderKey ?? "";
  if (aKey !== bKey) return aKey < bKey ? -1 : 1;
  return a.id < b.id ? -1 : Number(a.id !== b.id);
}

/** Returns ordered keys for an insertion before a sibling, or at the end when omitted. */
export function orderTaskInsertion(
  siblings: readonly TaskSibling[],
  count: number,
  beforeTaskId?: string,
): string[] | null {
  const ordered = siblings.toSorted(compareTaskPositions);
  const index =
    beforeTaskId === undefined
      ? ordered.length
      : ordered.findIndex(({ id }) => id === beforeTaskId);
  if (index < 0) return null;
  const after = ordered[index]?.subTaskOrderKey;
  let before = ordered[index - 1]?.subTaskOrderKey;
  if (before !== undefined && before === after) return null;
  return Array.from({ length: count }, () => (before = generateSortKeyBetween(before, after)));
}

export function taskSiblings(
  tasks: Iterable<Pick<TaskRow, "id" | "parentTaskId" | "subTaskOrderKey">>,
  parentTaskId: string,
  exclude: ReadonlySet<string> = new Set(),
): TaskSibling[] {
  const siblings: TaskSibling[] = [];
  for (const task of tasks) {
    if (
      task.parentTaskId === parentTaskId &&
      task.subTaskOrderKey !== null &&
      !exclude.has(task.id)
    ) {
      siblings.push({ id: task.id, subTaskOrderKey: task.subTaskOrderKey });
    }
  }
  return siblings;
}
