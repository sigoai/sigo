import {
  TASK_LABEL_NAME_LIMIT,
  WORKSPACE_TASK_LABEL_LIMIT,
  areTaskLabelNamesSimilar,
  compareTaskLabels,
  isCanonicalTaskLabel,
  taskLabelNameKey,
  type TaskLabelRow,
} from "@sigo/tasks/contract";

export interface TaskLabelOption {
  readonly label: TaskLabelRow;
  readonly section?: "Assigned" | "Suggested" | "Recent" | "Other labels";
  readonly match: "name" | "description" | "similar" | null;
}

export function taskLabelPickerOptions(
  labels: readonly TaskLabelRow[],
  openingAssignments: ReadonlySet<string>,
  query: string,
  suggested: readonly string[],
  recent: readonly string[],
  openingOrder: readonly string[],
): {
  readonly options: TaskLabelOption[];
  readonly name: string;
  readonly showCreate: boolean;
  readonly atCapacity: boolean;
  readonly invalidName: boolean;
} {
  const name = query.trim();
  const key = taskLabelNameKey(name);
  const canonical = labels.filter(isCanonicalTaskLabel);
  const active = canonical.filter(({ archivedAt }) => archivedAt === null).sort(compareTaskLabels);
  const options: TaskLabelOption[] = [];
  if (!key) {
    const remaining = new Map(active.map((label) => [label.id, label]));
    function append(ids: Iterable<string>, section?: TaskLabelOption["section"]) {
      for (const id of ids) {
        const label = remaining.get(id);
        if (!label) continue;
        options.push({ label, match: null, ...(section && { section }) });
        remaining.delete(id);
      }
    }
    append(
      openingOrder.filter((id) => openingAssignments.has(id)),
      "Assigned",
    );
    append(suggested, "Suggested");
    append(recent, "Recent");
    append(openingOrder, "Other labels");
    append(remaining.keys(), "Other labels");
  } else {
    for (const label of active) {
      if (label.nameKey.includes(key)) options.push({ label, match: "name" });
      else if (taskLabelNameKey(label.description).includes(key)) {
        options.push({ label, match: "description" });
      } else if (areTaskLabelNamesSimilar(label.name, name)) {
        options.push({ label, match: "similar" });
      }
    }
    const rank = { name: 0, description: 1, similar: 2 };
    options.sort(
      (a, b) =>
        Number(openingAssignments.has(b.label.id)) - Number(openingAssignments.has(a.label.id)) ||
        (a.match ? rank[a.match] : 0) - (b.match ? rank[b.match] : 0),
    );
  }

  return {
    options,
    name,
    showCreate: key.length > 0 && !canonical.some((label) => label.nameKey === key),
    atCapacity: canonical.length >= WORKSPACE_TASK_LABEL_LIMIT,
    invalidName: Array.from(name).length > TASK_LABEL_NAME_LIMIT,
  };
}
