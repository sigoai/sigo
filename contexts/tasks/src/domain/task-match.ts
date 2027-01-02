import {
  alignFolded,
  foldText,
  isPlainText,
  locateWords,
  splitWords,
  type TextRange,
  wordsMissingFrom,
} from "@sigo/commands";

import type { TaskRow } from "../contract/tasks.ts";

// The one rule for finding a Task by text (Design Decision 0281, ADR-0065). Every word of the query must
// appear, in any order, in the number, the title and the names of the labels taken together. A Task that
// needs its description for that is in the second circle and counted apart. The Command palette asks the same
// of a Task's title and labels, with the same words (`wordMatch` in `@sigo/commands`).
// `contexts/tasks/fixtures/match-tasks.json` holds the cases that this and `TaskQuery` of
// `sigo-workspace-replica` both pass.

/** The words of a query, folded. There is always at least one. */
export interface TaskQuery {
  readonly words: readonly string[];
  /** For each word, what finds it in a plain text (see `isPlainText`) as it was written. */
  readonly patterns: ReadonlyMap<string, RegExp>;
}

export type MatchableTask = Pick<TaskRow, "identifier" | "number" | "title"> & {
  /** Left out where descriptions are not searched. */
  readonly descriptionMarkdown?: string | undefined;
};

export interface MatchableTaskLabel {
  readonly id: string;
  readonly name: string;
}

/** What matched in each field. Ranges are in ascending order and do not touch. */
export interface TaskMatch {
  readonly identifier: readonly TextRange[];
  readonly title: readonly TextRange[];
  /** Only the labels whose name holds a word. */
  readonly labels: readonly { readonly labelId: string; readonly ranges: readonly TextRange[] }[];
  /** Set when the Task is found only together with its description. The ranges are in `snippet`. */
  readonly description: {
    readonly snippet: string;
    readonly ranges: readonly TextRange[];
  } | null;
}

const SNIPPET_CONTEXT_BEFORE = 28;
const SNIPPET_CONTEXT_AFTER = 64;
const ELLIPSIS = "...";

/** The words of `text`, or null when it has none and so asks for nothing. */
export function parseTaskQuery(text: string): TaskQuery | null {
  const words = splitWords(text);
  if (words.length === 0) return null;
  return { words, patterns: new Map(words.map((word) => [word, wordPattern(word)])) };
}

const ELLIPSIS_CHARACTER = "\u2026";

function wordPattern(folded: string): RegExp {
  const source = folded.replaceAll(/[!-@[-`{-~]/g, (character) => {
    const fullWidth = String.fromCharCode(character.charCodeAt(0) + 0xfee0);
    return /[0-9]/.test(character) ? `[${character}${fullWidth}]` : `[\\${character}${fullWidth}]`;
  });
  return new RegExp(source, "i");
}

interface FoldedTask {
  /** The title and the number. */
  readonly texts: readonly string[];
  hasPlainDescription?: boolean;
  /** Only for a description that could not be searched as it is. */
  description?: string;
}

// Folding costs more than searching. A row is replaced when it changes, so what was folded lives as long as
// the row, and the next letter of a query only searches.
const foldedTasks = new WeakMap<MatchableTask, FoldedTask>();

function foldedTask(task: MatchableTask): FoldedTask {
  let folded = foldedTasks.get(task);
  if (folded === undefined) {
    folded = { texts: [foldText(task.title), foldText(identifierOf(task))] };
    foldedTasks.set(task, folded);
  }
  return folded;
}

function identifierOf(task: MatchableTask): string {
  return task.identifier ?? (task.number === null ? "" : String(task.number));
}

/** The Task whose number is the whole text, as `45` or `PAY-45`. */
export function findTaskByNumber<T extends MatchableTask>(
  text: string,
  groups: readonly { readonly tasks: readonly T[] }[],
): T | undefined {
  const number = foldText(text).trim();
  if (number === "") return undefined;
  for (const { tasks } of groups) {
    const found = tasks.find(
      (task) => number === String(task.number) || number === foldText(identifierOf(task)),
    );
    if (found) return found;
  }
  return undefined;
}

/** Does ahead of a query what the first one does once for each row, so that the query only searches. */
export function prepareTaskSearch(task: MatchableTask): void {
  const folded = foldedTask(task);
  const source = task.descriptionMarkdown;
  if (source && !(folded.hasPlainDescription ??= isPlainText(source)))
    folded.description ??= foldText(source);
}

/** The words that are not in the first circle: the number, the title and `foldedLabelNames`. */
export function wordsMissingFromTask(
  query: TaskQuery,
  task: MatchableTask,
  foldedLabelNames: readonly string[],
): readonly string[] {
  return wordsMissingFrom(query.words, foldedTask(task).texts, foldedLabelNames);
}

/** Whether the description holds these words of the query. */
export function taskDescriptionHasWords(
  query: TaskQuery,
  task: MatchableTask,
  words: readonly string[],
): boolean {
  const source = task.descriptionMarkdown;
  if (!source) return false;
  const folded = foldedTask(task);
  const plain = (folded.hasPlainDescription ??= isPlainText(source));
  return words.every((word) => {
    const pattern = query.patterns.get(word);
    return pattern && plain && !(word.includes(".") && source.includes(ELLIPSIS_CHARACTER))
      ? pattern.test(source)
      : (folded.description ??= foldText(source)).includes(word);
  });
}

/** Where the query matches a Task with these labels, or null when it does not. */
export function matchTask(
  query: TaskQuery,
  task: MatchableTask,
  labels: readonly MatchableTaskLabel[],
): TaskMatch | null {
  const missing = wordsMissingFromTask(
    query,
    task,
    labels.map(({ name }) => foldText(name)),
  );
  if (missing.length > 0 && !taskDescriptionHasWords(query, task, missing)) return null;
  const { words } = query;
  return {
    identifier: locateWords(words, identifierOf(task)),
    title: locateWords(words, task.title),
    labels: labels
      .map(({ id, name }) => ({ labelId: id, ranges: locateWords(words, name) }))
      .filter(({ ranges }) => ranges.length > 0),
    description:
      missing.length > 0 ? describeMatch(words, missing, task.descriptionMarkdown ?? "") : null,
  };
}

/** The part of a description around the first word that only it has. */
function describeMatch(words: readonly string[], missing: readonly string[], source: string) {
  const folded = foldText(source);
  const hits = missing.map((word) => ({ at: folded.indexOf(word), length: word.length }));
  const hit = hits.reduce((first, next) => (next.at < first.at ? next : first));
  const { starts, ends } = alignFolded(source);
  // Move whole characters at a time, so that the cut never splits one.
  let from = hit.at;
  const earliest = (starts[from] ?? 0) - SNIPPET_CONTEXT_BEFORE;
  while (from > 0 && (starts[from - 1] ?? 0) >= earliest) from -= 1;
  let to = hit.at + hit.length - 1;
  const latest = (ends[to] ?? 0) + SNIPPET_CONTEXT_AFTER;
  while (to < ends.length - 1 && (ends[to + 1] ?? 0) <= latest) to += 1;
  const start = starts[from] ?? 0;
  const end = ends[to] ?? source.length;

  const shown = source.slice(start, end).replaceAll(/\p{White_Space}+/gu, " ");
  const prefix = start > 0 ? ELLIPSIS : "";
  return {
    snippet: prefix + shown + (end < source.length ? ELLIPSIS : ""),
    ranges: locateWords(words, shown).map((range) => ({
      start: range.start + prefix.length,
      end: range.end + prefix.length,
    })),
  };
}
