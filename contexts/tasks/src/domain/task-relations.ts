// The three relations between Tasks of one Workspace (Design Decision 0072, ADR-0132).

export const TASK_RELATION_KINDS: readonly ["blocked_by", "related_to", "duplicate_of"] = [
  "blocked_by",
  "related_to",
  "duplicate_of",
];
export type TaskRelationKind = (typeof TASK_RELATION_KINDS)[number];

/** `taskId` is blocked by, related to, or a duplicate of `relatedTaskId`. */
export interface TaskRelation {
  readonly kind: TaskRelationKind;
  readonly taskId: string;
  readonly relatedTaskId: string;
}

/** What a relation is called on the page of one of its Tasks, in the order in which they are shown. */
export const TASK_RELATION_SIDES: readonly [
  "blocked_by",
  "blocking",
  "related_to",
  "duplicate_of",
  "duplicates",
] = ["blocked_by", "blocking", "related_to", "duplicate_of", "duplicates"];
export type TaskRelationSide = (typeof TASK_RELATION_SIDES)[number];

export const TASK_RELATION_SIDE_LABELS: Readonly<Record<TaskRelationSide, string>> = {
  blocked_by: "Blocked by",
  blocking: "Blocking",
  related_to: "Related to",
  duplicate_of: "Duplicate of",
  duplicates: "Duplicates",
};

/** How a sentence continues after "PAY-44 is". */
export const TASK_RELATION_PHRASES: Readonly<Record<TaskRelationSide, string>> = {
  blocked_by: "blocked by",
  blocking: "blocking",
  related_to: "related to",
  duplicate_of: "a duplicate of",
  duplicates: "the original of",
};

/** The order in which they were set. */
export function compareTaskRelations(
  left: { readonly id: string; readonly createdAt: number },
  right: { readonly id: string; readonly createdAt: number },
): number {
  return left.createdAt - right.createdAt || (left.id < right.id ? -1 : 1);
}

/** The one form of a relation: `Related to` has no direction, so its smaller id comes first. */
export function normalizeTaskRelation({ kind, taskId, relatedTaskId }: TaskRelation): TaskRelation {
  return kind === "related_to" && relatedTaskId < taskId
    ? { kind, taskId: relatedTaskId, relatedTaskId: taskId }
    : { kind, taskId, relatedTaskId };
}

/** Derived, so that two people who set the same relation write the same row. */
export function taskRelationId(relation: TaskRelation): string {
  const { kind, taskId, relatedTaskId } = normalizeTaskRelation(relation);
  return `${kind}:${taskId}:${relatedTaskId}`;
}

/** The relation that `side` on the page of `taskId` means. */
export function taskRelationFromSide(
  taskId: string,
  side: TaskRelationSide,
  otherTaskId: string,
): TaskRelation {
  switch (side) {
    case "blocking":
      return { kind: "blocked_by", taskId: otherTaskId, relatedTaskId: taskId };
    case "duplicates":
      return { kind: "duplicate_of", taskId: otherTaskId, relatedTaskId: taskId };
    default:
      return normalizeTaskRelation({ kind: side, taskId, relatedTaskId: otherTaskId });
  }
}

const OTHER_SIDE: Readonly<Record<TaskRelationKind, TaskRelationSide>> = {
  blocked_by: "blocking",
  related_to: "related_to",
  duplicate_of: "duplicates",
};

/** How `taskId` reads the relation, or undefined when it is not one of its Tasks. */
export function taskRelationSide(
  { kind, taskId: source, relatedTaskId: target }: TaskRelation,
  taskId: string,
): { readonly side: TaskRelationSide; readonly otherTaskId: string } | undefined {
  if (source === taskId) return { side: kind, otherTaskId: target };
  if (target !== taskId) return undefined;
  return { side: OTHER_SIDE[kind], otherTaskId: source };
}

/**
 * Every Task that `taskId` leads to along one kind: what it waits for, directly or through others.
 * With `reverse`, every Task that leads to it.
 */
export function reachableTaskIds(
  relations: Iterable<TaskRelation>,
  kind: TaskRelationKind,
  taskId: string,
  reverse = false,
): ReadonlySet<string> {
  const next = new Map<string, string[]>();
  for (const relation of relations) {
    if (relation.kind !== kind) continue;
    const [from, to] = reverse
      ? [relation.relatedTaskId, relation.taskId]
      : [relation.taskId, relation.relatedTaskId];
    const targets = next.get(from);
    if (targets) targets.push(to);
    else next.set(from, [to]);
  }
  const reached = new Set<string>();
  const pending = [...(next.get(taskId) ?? [])];
  for (const id of pending) {
    if (reached.has(id)) continue;
    reached.add(id);
    pending.push(...(next.get(id) ?? []));
  }
  return reached;
}
