import type { TaskRow } from "../contract.ts";
import type { TaskLabelRow } from "../contract/task-labels.ts";
import { DEFAULT_TASK_STATUSES, isStatusCategoryClosed, type TaskStatusRow } from "./statuses.ts";
import { resolveTaskLabel, type TaskLabelReference } from "./task-labels.ts";

export const TASK_LABEL_MATCH_MODES = ["any", "all", "none"] as const;
export type TaskLabelMatchMode = (typeof TASK_LABEL_MATCH_MODES)[number];
export type TaskLabelFilterOption = string | null;
export type TaskLabelFilter = Readonly<
  Record<TaskLabelMatchMode, readonly TaskLabelFilterOption[]>
>;
export type TaskLabelIndex = ReadonlyMap<string, TaskLabelReference>;

export const EMPTY_TASK_LABEL_FILTER: TaskLabelFilter = { any: [], all: [], none: [] };

export function buildTaskLabelIndex<T extends TaskLabelReference>(
  labels: readonly T[],
): ReadonlyMap<string, T> {
  const byId = new Map(labels.map((label) => [label.id, label]));
  const resolved = new Map<string, T>();
  for (const label of labels) {
    const target = resolveTaskLabel(label.id, byId);
    if (target) resolved.set(label.id, target);
  }
  return resolved;
}

export function normalizeTaskLabelFilter(
  filter: TaskLabelFilter,
  labels: TaskLabelIndex,
): TaskLabelFilter {
  const normalized: Record<TaskLabelMatchMode, TaskLabelFilterOption[]> = {
    any: [],
    all: [],
    none: [],
  };
  const seen = new Set<TaskLabelFilterOption>();
  // A merge can make distinct selections collide. The most restrictive mode takes precedence.
  for (const mode of ["none", "all", "any"] as const) {
    for (const option of filter[mode]) {
      const id = option === null ? null : labels.get(option)?.id;
      if (id === undefined || seen.has(id)) continue;
      seen.add(id);
      normalized[mode].push(id);
    }
  }
  return normalized;
}

const unlabeled: ReadonlySet<TaskLabelFilterOption> = new Set([null]);

export function taskLabelMembership(
  labelIds: readonly string[] | undefined,
  labels: TaskLabelIndex,
): ReadonlySet<TaskLabelFilterOption> {
  if (!labelIds?.length) return unlabeled;
  const membership = new Set<TaskLabelFilterOption>();
  for (const labelId of labelIds) {
    const label = labels.get(labelId);
    if (label) membership.add(label.id);
  }
  return membership.size > 0 ? membership : unlabeled;
}

export function addTaskLabelCounts(
  counts: Map<TaskLabelFilterOption, number>,
  membership: ReadonlySet<TaskLabelFilterOption>,
): void {
  for (const id of membership) counts.set(id, (counts.get(id) ?? 0) + 1);
}

export function compileTaskLabelFilter(filter: TaskLabelFilter) {
  const modeById = new Map<TaskLabelFilterOption, TaskLabelMatchMode>();
  for (const mode of TASK_LABEL_MATCH_MODES) {
    for (const id of filter[mode]) modeById.set(id, mode);
  }
  const anyRequired = filter.any.length > 0;
  const allRequired = filter.all.length;
  return (membership: ReadonlySet<TaskLabelFilterOption>): boolean => {
    let anyHit = !anyRequired;
    let allHits = 0;
    for (const id of membership) {
      const mode = modeById.get(id);
      if (mode === "none") return false;
      if (mode === "any") anyHit = true;
      if (mode === "all") allHits += 1;
    }
    return anyHit && allHits === allRequired;
  };
}

export function countOpenTaskLabels(
  tasks: readonly Pick<TaskRow, "statusId" | "labelIds" | "deletedAt">[],
  statuses: readonly TaskStatusRow[],
  labels: ReadonlyMap<string, TaskLabelRow>,
): ReadonlyMap<TaskLabelFilterOption, number> {
  const closedStatuses = new Set(
    (statuses.length > 0 ? statuses : DEFAULT_TASK_STATUSES)
      .filter(({ category }) => isStatusCategoryClosed(category))
      .map(({ id }) => id),
  );
  const counts = new Map<TaskLabelFilterOption, number>();
  for (const task of tasks) {
    if (task.deletedAt !== null || closedStatuses.has(task.statusId)) continue;
    addTaskLabelCounts(counts, taskLabelMembership(task.labelIds, labels));
  }
  return counts;
}
