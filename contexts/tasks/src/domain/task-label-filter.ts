import type { TaskRow } from "../contract.ts";
import type { TaskLabelRow } from "../contract/task-labels.ts";
import {
  DEFAULT_TASK_STATUSES,
  isStatusCategoryClosed,
  resolveTaskStatus,
  type TaskStatusRow,
} from "./statuses.ts";
import { resolveTaskLabel, type TaskLabelReference } from "./task-labels.ts";

export const TASK_LABEL_MATCH_MODES = ["any", "all", "none"] as const;
export type TaskLabelMatchMode = (typeof TASK_LABEL_MATCH_MODES)[number];
export interface TaskLabelGroupFilterOption {
  readonly groupId: string;
}
export type TaskLabelFilterOption = string | null | TaskLabelGroupFilterOption;

export function taskLabelFilterOptionKey(option: TaskLabelFilterOption): string {
  return option === null
    ? "empty"
    : typeof option === "string"
      ? "label-" + option
      : "group-" + option.groupId;
}
export type TaskLabelFilter = Readonly<
  Record<TaskLabelMatchMode, readonly TaskLabelFilterOption[]>
>;
export interface TaskLabelIndex<
  T extends TaskLabelReference = TaskLabelReference,
> extends ReadonlyMap<string, T> {
  readonly groupOptions?: ReadonlyMap<string, TaskLabelGroupFilterOption>;
}

export const EMPTY_TASK_LABEL_FILTER: TaskLabelFilter = { any: [], all: [], none: [] };

export function buildTaskLabelIndex<T extends TaskLabelReference>(
  labels: readonly T[],
  groups?: ReadonlyMap<string, unknown>,
): TaskLabelIndex<T> {
  const byId = new Map(labels.map((label) => [label.id, label]));
  const resolved = new Map<string, T>();
  for (const label of labels) {
    const target = resolveTaskLabel(label.id, byId);
    if (target) resolved.set(label.id, target);
  }
  if (!groups?.size) return resolved;
  const groupOptions = new Map([...groups.keys()].map((groupId) => [groupId, { groupId }]));
  return Object.assign(resolved, { groupOptions });
}

export function normalizeTaskLabelFilter(
  filter: TaskLabelFilter,
  labels: TaskLabelIndex,
  /** Keeps labels that are gone, to show that the filter still asks for them. */
  keepMissing = false,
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
      const known =
        option === null
          ? null
          : typeof option === "string"
            ? labels.get(option)?.id
            : labels.groupOptions?.get(option.groupId);
      const id = known === undefined && keepMissing ? option : known;
      if (id === undefined || seen.has(id)) continue;
      seen.add(id);
      normalized[mode].push(id);
    }
  }
  return normalized;
}

/**
 * True when no Task can match because a label or label group the filter needs is gone. Dropping the
 * condition instead would silently show every Task.
 */
export function requiresMissingTaskLabel(filter: TaskLabelFilter, labels: TaskLabelIndex): boolean {
  const missing = (option: TaskLabelFilterOption) =>
    option !== null &&
    (typeof option === "string" ? !labels.has(option) : !labels.groupOptions?.has(option.groupId));
  return filter.all.some(missing) || (filter.any.length > 0 && filter.any.every(missing));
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
    if (!label) continue;
    membership.add(label.id);
    const group = label.groupId == null ? undefined : labels.groupOptions?.get(label.groupId);
    if (group) membership.add(group);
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
  const allStatuses = statuses.length > 0 ? statuses : DEFAULT_TASK_STATUSES;
  const statusById = new Map(allStatuses.map((status) => [status.id, status]));
  const counts = new Map<TaskLabelFilterOption, number>();
  for (const task of tasks) {
    if (task.deletedAt !== null) continue;
    const status = resolveTaskStatus(task.statusId, statusById);
    if (status && isStatusCategoryClosed(status.category)) continue;
    addTaskLabelCounts(counts, taskLabelMembership(task.labelIds, labels));
  }
  return counts;
}
