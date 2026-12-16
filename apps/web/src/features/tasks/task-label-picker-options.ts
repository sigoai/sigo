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
  readonly match: "name" | "description" | "similar" | null;
}

export function taskLabelPickerOptions(
  labels: readonly TaskLabelRow[],
  openingAssignments: ReadonlySet<string>,
  query: string,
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
    const assigned = active.filter(({ id }) => openingAssignments.has(id));
    const available = active.filter(({ id }) => !openingAssignments.has(id));
    options.push(...[...assigned, ...available].map((label) => ({ label, match: null }) as const));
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
    options.sort((a, b) => (a.match ? rank[a.match] : 0) - (b.match ? rank[b.match] : 0));
  }

  return {
    options,
    name,
    showCreate: key.length > 0 && !canonical.some((label) => label.nameKey === key),
    atCapacity: canonical.length >= WORKSPACE_TASK_LABEL_LIMIT,
    invalidName: Array.from(name).length > TASK_LABEL_NAME_LIMIT,
  };
}
