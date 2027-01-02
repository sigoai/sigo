import { orderTaskInsertion, taskSiblings } from "./task-sort.ts";
import type { MoveTaskPositionInput, TaskRow } from "./tasks.ts";

type MovePatch = Partial<
  Pick<TaskRow, "parentTaskId" | "subTaskOrderKey" | "projectId" | "outcomeId" | "updatedAt">
>;

export function previewTaskMove(
  tasks: readonly TaskRow[],
  move: MoveTaskPositionInput,
  now: number,
): ReadonlyMap<string, MovePatch> {
  const rows = new Map(tasks.map((task) => [task.id, task]));
  const unique = new Set(move.ids);
  const patches = new Map<string, MovePatch>();
  if (unique.size !== move.ids.length || move.ids.some((id) => !rows.has(id))) return patches;

  const ids = move.keepPositionInParent
    ? move.ids.filter((id) => rows.get(id)?.parentTaskId !== move.parentTaskId)
    : move.ids;
  const moving = new Set(ids);
  const parent = move.parentTaskId === null ? null : rows.get(move.parentTaskId);
  if (parent === undefined || (parent === null && move.beforeTaskId !== undefined)) return patches;
  const seen = new Set(moving);
  for (
    let row = parent;
    row;
    row = row.parentTaskId === null ? null : (rows.get(row.parentTaskId) ?? null)
  ) {
    if (seen.has(row.id) || row.deletedAt !== null) return patches;
    seen.add(row.id);
  }
  const keys =
    parent &&
    orderTaskInsertion(taskSiblings(tasks, parent.id, moving), moving.size, move.beforeTaskId);
  if (parent && !keys) return patches;

  const children = new Map<string, TaskRow[]>();
  for (const task of tasks) {
    if (task.parentTaskId === null || moving.has(task.id)) continue;
    const siblings = children.get(task.parentTaskId);
    if (siblings) siblings.push(task);
    else children.set(task.parentTaskId, [task]);
  }

  for (const [index, id] of ids.entries()) {
    const task = rows.get(id);
    if (!task || task.deletedAt !== null) return new Map();
    const projectId = parent === null ? task.projectId : parent.projectId;
    const outcomeId = parent === null ? task.outcomeId : parent.outcomeId;
    patches.set(id, {
      parentTaskId: move.parentTaskId,
      subTaskOrderKey: keys?.[index] ?? null,
      projectId,
      outcomeId,
      updatedAt: now,
    });
    const pending = [...(children.get(id) ?? [])];
    while (pending.length > 0) {
      const child = pending.pop();
      if (!child || patches.has(child.id)) continue;
      patches.set(child.id, { projectId, outcomeId });
      for (const descendant of children.get(child.id) ?? []) pending.push(descendant);
    }
  }
  return patches;
}
