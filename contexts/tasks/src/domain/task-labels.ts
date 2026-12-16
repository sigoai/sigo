export interface TaskLabelReference {
  readonly id: string;
  readonly nameKey: string;
  readonly mergedIntoId: string | null;
  readonly deletedAt: number | null;
  readonly groupId?: string | null;
}

export function taskLabelNameKey(name: string): string {
  const normalized = name.normalize("NFKC").trim().replaceAll(/\s+/gu, " ");
  return Array.from(normalized, (character) => {
    // Default Unicode case folding keeps dotless I and folds Cherokee to uppercase.
    // Per-character case conversions expand full folds and avoid contextual final sigma.
    if (character === "\u0131") return character;
    if (/\p{Script=Cherokee}/u.test(character)) return character.toUpperCase();
    return character.toLowerCase().toUpperCase().toLowerCase();
  }).join("");
}

export function compareTaskLabels(
  left: Pick<TaskLabelReference, "nameKey">,
  right: Pick<TaskLabelReference, "nameKey">,
): number {
  if (left.nameKey === right.nameKey) return 0;
  const a = Array.from(left.nameKey);
  const b = Array.from(right.nameKey);
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const difference = (a[index]?.codePointAt(0) ?? 0) - (b[index]?.codePointAt(0) ?? 0);
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}

type TaskLabelGroupOrder = ReadonlyMap<
  string,
  { readonly nameKey: string; readonly selection: "one" | "many" }
>;

export function compareGroupedTaskLabels(
  left: Pick<TaskLabelReference, "nameKey" | "groupId">,
  right: Pick<TaskLabelReference, "nameKey" | "groupId">,
  groups?: TaskLabelGroupOrder,
): number {
  const groupOf = ({ groupId }: Pick<TaskLabelReference, "groupId">) => {
    const group = groupId == null ? undefined : groups?.get(groupId);
    return group?.selection === "one" ? group : undefined;
  };
  const leftGroup = groupOf(left);
  const rightGroup = groupOf(right);
  if (leftGroup && rightGroup)
    return compareTaskLabels(leftGroup, rightGroup) || compareTaskLabels(left, right);
  return Number(!!rightGroup) - Number(!!leftGroup) || compareTaskLabels(left, right);
}

export function traceTaskLabel<T extends TaskLabelReference>(
  id: string,
  labels: ReadonlyMap<string, T>,
): T | undefined {
  const visited = new Set<string>();
  let current = labels.get(id);
  while (current && !visited.has(current.id)) {
    if (current.deletedAt !== null || current.mergedIntoId === null) return current;
    visited.add(current.id);
    current = labels.get(current.mergedIntoId);
  }
  return undefined;
}

export function resolveTaskLabel<T extends TaskLabelReference>(
  id: string,
  labels: ReadonlyMap<string, T>,
): T | undefined {
  const label = traceTaskLabel(id, labels);
  return label?.deletedAt === null ? label : undefined;
}

/** Resolve stored references before presenting or filtering a Task's labels. */
export function resolveTaskLabels<T extends TaskLabelReference>(
  labelIds: readonly string[],
  labels: ReadonlyMap<string, T>,
  groups?: TaskLabelGroupOrder,
): T[] {
  const resolved = new Map<string, T>();
  for (const id of labelIds) {
    const label = resolveTaskLabel(id, labels);
    if (label) resolved.set(label.id, label);
  }
  return [...resolved.values()].sort(
    groups?.size ? (a, b) => compareGroupedTaskLabels(a, b, groups) : compareTaskLabels,
  );
}

function singularForms(name: string): string[] {
  if (name.endsWith("ies")) return [name.slice(0, -3) + "y", name.slice(0, -1)];
  if (/(?:ch|sh|s|x|z)es$/u.test(name)) return [name.slice(0, -2), name.slice(0, -1)];
  if (name.endsWith("s") && name.length > 1) return [name.slice(0, -1)];
  return [];
}

function isOneLetterApart(left: string, right: string): boolean {
  const a = Array.from(left);
  const b = Array.from(right);
  if (Math.abs(a.length - b.length) > 1) return false;
  const firstDifference = a.findIndex((letter, index) => letter !== b[index]);
  const index = firstDifference === -1 ? a.length : firstDifference;
  const letter = /\p{L}/u;
  if (a.length === b.length) {
    return (
      letter.test(a[index] ?? "") &&
      letter.test(b[index] ?? "") &&
      a.slice(index + 1).join("") === b.slice(index + 1).join("")
    );
  }
  const [shorter, longer] = a.length < b.length ? [a, b] : [b, a];
  return (
    letter.test(longer[index] ?? "") &&
    shorter.slice(index).join("") === longer.slice(index + 1).join("")
  );
}

/** The near-name rule shared by label creation and merge recommendations. */
export function areTaskLabelNamesSimilar(left: string, right: string): boolean {
  const a = taskLabelNameKey(left).replaceAll(/[\s\p{Dash_Punctuation}]/gu, "");
  const b = taskLabelNameKey(right).replaceAll(/[\s\p{Dash_Punctuation}]/gu, "");
  if (a.length === 0 || b.length === 0) return false;
  return (
    a === b ||
    singularForms(a).includes(b) ||
    singularForms(b).includes(a) ||
    isOneLetterApart(a, b)
  );
}
