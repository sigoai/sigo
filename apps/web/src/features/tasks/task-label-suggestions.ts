import {
  compareTaskLabels,
  resolveTaskLabel,
  type TaskLabelRow,
  type TaskRow,
} from "@sigo/tasks/contract";

type SuggestionTask = Pick<TaskRow, "id" | "title" | "projectId" | "deletedAt" | "labelIds">;
type SuggestionLabel = Pick<
  TaskLabelRow,
  "id" | "name" | "nameKey" | "deletedAt" | "mergedIntoId" | "archivedAt"
>;

export interface TaskLabelSuggestionContext {
  readonly title: string;
  readonly projectId?: string | null | undefined;
  readonly parentId?: string | null | undefined;
  readonly taskId?: string | undefined;
  readonly selectedIds?: readonly string[] | undefined;
}

const COMMON_WORDS = new Set([
  "add",
  "and",
  "are",
  "check",
  "create",
  "fix",
  "for",
  "from",
  "have",
  "into",
  "make",
  "new",
  "remove",
  "task",
  "test",
  "the",
  "this",
  "update",
  "use",
  "with",
]);

function normalize(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function titleTerms(title: string): readonly string[] {
  const terms = new Set<string>();
  for (const word of title.split(" ")) {
    if (/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+$/u.test(word)) {
      const characters = Array.from(word);
      for (let index = 1; index < characters.length; index++) {
        terms.add(`${characters[index - 1]}${characters[index]}`);
      }
    } else if (word.length >= 3 && !COMMON_WORDS.has(word)) {
      terms.add(` ${word} `);
    }
    if (terms.size >= 12) break;
  }
  return [...terms].slice(0, 12);
}

/** Rank only labels with positive evidence in the local replica. */
export function suggestTaskLabelIds(
  labels: readonly SuggestionLabel[],
  tasks: readonly SuggestionTask[],
  context: TaskLabelSuggestionContext,
): readonly string[] {
  const title = normalize(context.title);
  if (!title) return [];
  const selected = new Set(context.selectedIds);
  const scores = new Map<string, { direct: number; similar: number; project: number }>();
  const available = labels.filter(
    ({ id, archivedAt, deletedAt, mergedIntoId }) =>
      archivedAt === null && deletedAt === null && mergedIntoId === null && !selected.has(id),
  );
  const aliases = new Map<string, string>();
  if (labels.some(({ mergedIntoId }) => mergedIntoId !== null)) {
    const byId = new Map(labels.map((label) => [label.id, label]));
    for (const label of labels) {
      if (label.mergedIntoId === null) continue;
      const canonical = resolveTaskLabel(label.id, byId);
      if (canonical) aliases.set(label.id, canonical.id);
    }
  }
  for (const label of available) {
    const name = normalize(label.name);
    const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(name);
    const matches =
      name.length >= (cjk ? 2 : 3) &&
      (cjk ? title.includes(name) : ` ${title} `.includes(` ${name} `));
    scores.set(label.id, { direct: matches ? 10 : 0, similar: 0, project: 0 });
  }
  const terms = titleTerms(title);
  let projectTaskCount = 0;
  for (const task of tasks) {
    if (task.id === context.taskId || task.deletedAt !== null) continue;
    const inProject = context.projectId != null && context.projectId === task.projectId;
    if (inProject) projectTaskCount++;
    if (task.labelIds.length === 0) continue;
    const isParent = task.id === context.parentId;
    let overlap = 0;
    if (!isParent && terms.length > 0) {
      const candidate = ` ${normalize(task.title)} `;
      for (const term of terms) if (candidate.includes(term)) overlap++;
    }
    // A single shared term needs repetition. Cap the contribution of near-duplicates.
    const similarity = overlap > 1 ? 4 + Math.min(overlap, 4) : overlap;
    for (const id of task.labelIds) {
      const score = scores.get(aliases.get(id) ?? id);
      if (!score) continue;
      if (isParent) score.direct += 8;
      if (inProject) score.project++;
      score.similar = Math.min(7, score.similar + similarity);
    }
  }

  return available
    .flatMap((label) => {
      const evidence = scores.get(label.id);
      if (!evidence) return [];
      const project = evidence.project >= 2 && evidence.project / projectTaskCount >= 0.35;
      const score = evidence.direct + evidence.similar + (project ? 3 : 0);
      return score >= 3 ? [{ label, score }] : [];
    })
    .sort((a, b) => b.score - a.score || compareTaskLabels(a.label, b.label))
    .slice(0, 3)
    .map(({ label }) => label.id);
}
