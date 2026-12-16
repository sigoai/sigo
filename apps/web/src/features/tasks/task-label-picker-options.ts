import {
  TASK_LABEL_NAME_LIMIT,
  WORKSPACE_TASK_LABEL_LIMIT,
  areTaskLabelNamesSimilar,
  compareGroupedTaskLabels,
  compareTaskLabels,
  isCanonicalTaskLabel,
  taskLabelNameKey,
  type TaskLabelRow,
  type TaskLabelGroupRow,
} from "@sigo/tasks/contract";

export interface TaskLabelOption {
  readonly label: TaskLabelRow;
  readonly section?: "Assigned" | "Suggested" | "Recent" | "Group" | "Other labels";
  readonly group: TaskLabelGroupRow | undefined;
  readonly match: "name" | "group" | "description" | "similar" | null;
}

export function taskLabelPickerOptions(
  labels: readonly TaskLabelRow[],
  groups: ReadonlyMap<string, TaskLabelGroupRow>,
  openingAssignments: ReadonlySet<string>,
  query: string,
  suggested: readonly string[],
  recent: readonly string[],
  openingOrder: readonly string[],
  openingCoverage?: ReadonlyMap<string, number>,
): {
  readonly options: TaskLabelOption[];
  readonly name: string;
  readonly showCreate: boolean;
  readonly archivedMatch: TaskLabelRow | undefined;
  readonly atCapacity: boolean;
  readonly invalidName: boolean;
} {
  const name = query.trim();
  const key = taskLabelNameKey(name);
  const canonical = labels.filter(isCanonicalTaskLabel);
  const active = canonical
    .filter(({ archivedAt }) => archivedAt === null)
    .sort((a, b) => compareGroupedTaskLabels(a, b, groups));
  const compareCoverage = (a: string, b: string) =>
    (openingCoverage?.get(b) ?? 0) - (openingCoverage?.get(a) ?? 0);
  const groupOf = (label: TaskLabelRow) =>
    label.groupId === null ? undefined : groups.get(label.groupId);
  const options: TaskLabelOption[] = [];
  if (!key) {
    const remaining = new Map(active.map((label) => [label.id, label]));
    function append(ids: Iterable<string>, section?: TaskLabelOption["section"]) {
      for (const id of ids) {
        const label = remaining.get(id);
        if (!label) continue;
        options.push({ label, group: groupOf(label), match: null, ...(section && { section }) });
        remaining.delete(id);
      }
    }
    append(
      openingOrder.filter((id) => openingAssignments.has(id)).sort(compareCoverage),
      "Assigned",
    );
    append(suggested, "Suggested");
    append(recent, "Recent");
    const browseOrder = [...new Set([...openingOrder, ...remaining.keys()])];
    for (const group of [...groups.values()].sort(compareTaskLabels)) {
      append(
        browseOrder.filter((id) => remaining.get(id)?.groupId === group.id),
        "Group",
      );
    }
    append(browseOrder, "Other labels");
  } else {
    for (const label of active) {
      const group = groupOf(label);
      if (label.nameKey.includes(key)) options.push({ label, group, match: "name" });
      else if (group?.nameKey.includes(key)) options.push({ label, group, match: "group" });
      else if (taskLabelNameKey(label.description).includes(key)) {
        options.push({ label, group, match: "description" });
      } else if (areTaskLabelNamesSimilar(label.name, name)) {
        options.push({ label, group, match: "similar" });
      }
    }
    const rank = { name: 0, group: 1, description: 2, similar: 3 };
    options.sort(
      (a, b) =>
        compareCoverage(a.label.id, b.label.id) ||
        Number(openingAssignments.has(b.label.id)) - Number(openingAssignments.has(a.label.id)) ||
        (a.match ? rank[a.match] : 0) - (b.match ? rank[b.match] : 0),
    );
  }

  return {
    options,
    name,
    showCreate: key.length > 0 && !canonical.some((label) => label.nameKey === key),
    archivedMatch: key
      ? canonical.find((label) => label.archivedAt !== null && label.nameKey === key)
      : undefined,
    atCapacity: canonical.length >= WORKSPACE_TASK_LABEL_LIMIT,
    invalidName: Array.from(name).length > TASK_LABEL_NAME_LIMIT,
  };
}
