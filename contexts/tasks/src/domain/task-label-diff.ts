import type { TaskLabelChanges } from "../contract/task-labels.ts";
import { resolveTaskLabel, traceTaskLabel, type TaskLabelReference } from "./task-labels.ts";

export interface TaskLabelDiff {
  readonly addLabelIds?: readonly string[] | undefined;
  readonly removeLabelIds?: readonly string[] | undefined;
}

export function diffTaskLabelAssignments(
  before: readonly string[],
  after: readonly string[],
): TaskLabelChanges {
  const previous = new Set(before);
  const next = new Set(after);
  return {
    added: after.filter((id) => !previous.has(id)),
    removed: before.filter((id) => !next.has(id)),
  };
}

export function planTaskLabelDiff(
  currentIds: readonly string[],
  input: TaskLabelDiff,
  labels: ReadonlyMap<string, TaskLabelReference>,
  groups: ReadonlyMap<string, { readonly selection: "one" | "many" }>,
): { nextIds: string[]; unknownAdds: string[]; deletedAdds: string[] } {
  const targetId = (id: string) => resolveTaskLabel(id, labels)?.id ?? id;
  const removed = new Set((input.removeLabelIds ?? []).map(targetId));
  const next = new Map(
    currentIds.flatMap((id) => (removed.has(targetId(id)) ? [] : [[id, targetId(id)] as const])),
  );
  const unknownAdds: string[] = [];
  const deletedAdds = new Set<string>();
  for (const id of input.addLabelIds ?? []) {
    const label = traceTaskLabel(id, labels);
    if (!label) {
      unknownAdds.push(id);
      continue;
    }
    if (label.deletedAt !== null) {
      deletedAdds.add(label.id);
      continue;
    }
    const groupId = label.groupId;
    const exclusive = groupId != null && groups.get(groupId)?.selection === "one";
    let alreadyAssigned = false;
    for (const [rawId, canonicalId] of next) {
      if (canonicalId === label.id) alreadyAssigned = true;
      else if (exclusive && labels.get(canonicalId)?.groupId === groupId) next.delete(rawId);
    }
    if (!alreadyAssigned) next.set(label.id, label.id);
  }
  return { nextIds: [...next.keys()], unknownAdds, deletedAdds: [...deletedAdds] };
}

export function planTaskLabelEdits(
  currentIds: readonly string[],
  edits: readonly TaskLabelDiff[],
  labels: ReadonlyMap<string, TaskLabelReference>,
  groups: ReadonlyMap<string, { readonly selection: "one" | "many" }>,
): { nextIds: readonly string[]; unknownAdds: string[]; deletedAdds: string[] } {
  let nextIds = currentIds;
  const unknownAdds: string[] = [];
  const deletedAdds = new Set<string>();
  for (const edit of edits) {
    const step = planTaskLabelDiff(nextIds, edit, labels, groups);
    nextIds = step.nextIds;
    unknownAdds.push(...step.unknownAdds);
    for (const id of step.deletedAdds) deletedAdds.add(id);
  }
  return { nextIds, unknownAdds, deletedAdds: [...deletedAdds] };
}
