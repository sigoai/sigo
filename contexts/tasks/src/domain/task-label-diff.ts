import { resolveTaskLabel, type TaskLabelReference } from "./task-labels.ts";

export interface TaskLabelDiff {
  readonly addLabelIds?: readonly string[] | undefined;
  readonly removeLabelIds?: readonly string[] | undefined;
}

export function planTaskLabelDiff(
  currentIds: readonly string[],
  input: TaskLabelDiff,
  labels: ReadonlyMap<string, TaskLabelReference>,
  groups: ReadonlyMap<string, { readonly selection: "one" | "many" }>,
): { nextIds: string[]; unknownAdds: string[] } {
  const targetId = (id: string) => resolveTaskLabel(id, labels)?.id ?? id;
  const removed = new Set((input.removeLabelIds ?? []).map(targetId));
  const next = new Map(
    currentIds.flatMap((id) => (removed.has(targetId(id)) ? [] : [[id, targetId(id)] as const])),
  );
  const unknownAdds: string[] = [];
  for (const id of input.addLabelIds ?? []) {
    const label = resolveTaskLabel(id, labels);
    if (!label) {
      unknownAdds.push(id);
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
  return { nextIds: [...next.keys()], unknownAdds };
}

export function planTaskLabelEdits(
  currentIds: readonly string[],
  edits: readonly TaskLabelDiff[],
  labels: ReadonlyMap<string, TaskLabelReference>,
  groups: ReadonlyMap<string, { readonly selection: "one" | "many" }>,
): { nextIds: readonly string[]; unknownAdds: string[] } {
  let nextIds = currentIds;
  const unknownAdds: string[] = [];
  for (const edit of edits) {
    const step = planTaskLabelDiff(nextIds, edit, labels, groups);
    nextIds = step.nextIds;
    unknownAdds.push(...step.unknownAdds);
  }
  return { nextIds, unknownAdds };
}
