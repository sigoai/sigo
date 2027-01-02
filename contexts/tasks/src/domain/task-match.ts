import {
  characterStartFrom,
  characterStartUpTo,
  findInLongText,
  foldText,
  hasEveryWord,
  hasWord,
  locateWords,
  type LongText,
  longText,
  longTextHasWord,
  type SearchWords,
  searchWords,
  type TextRange,
} from "@sigo/commands";

import type { TaskRow } from "../contract/tasks.ts";

// The one rule for finding a Task by text (Design Decision 0281, ADR-0065). Every word of the query must
// appear, in any order, in the number, the title and the names of the labels taken together. A Task that
// needs its description for that is in the second circle and counted apart. `hasEveryWord` of `@sigo/commands`
// decides it, as it does for a Task in the Command palette.
// `contexts/tasks/fixtures/match-tasks.json` holds the cases that this and `TaskQuery` of
// `sigo-workspace-replica` both pass.

/** The words of a query, folded. There is always at least one. */
export type TaskQuery = SearchWords;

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
  const search = searchWords(text);
  return search.words.length === 0 ? null : search;
}

// Lives as long as the row: a row is replaced when it changes.
const descriptions = new WeakMap<MatchableTask, LongText>();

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
  descriptionOf(task);
}

function descriptionOf(task: MatchableTask): LongText {
  let description = descriptions.get(task);
  if (description === undefined) {
    description = longText(task.descriptionMarkdown ?? "");
    descriptions.set(task, description);
  }
  return description;
}

/** The texts of the first circle. */
function listedTexts(task: MatchableTask, labelNames: readonly string[]): readonly string[] {
  return [task.title, identifierOf(task), ...labelNames];
}

/** Whether the first circle holds every word: the number, the title and the names of the labels. */
export function taskHasWords(
  query: TaskQuery,
  task: MatchableTask,
  labelNames: readonly string[],
): boolean {
  return hasEveryWord(query, listedTexts(task, labelNames));
}

/** Whether the description holds every word that the first circle does not. */
export function taskDescriptionHasOtherWords(
  query: TaskQuery,
  task: MatchableTask,
  labelNames: readonly string[],
): boolean {
  const description = descriptionOf(task);
  const texts = listedTexts(task, labelNames);
  for (const word of query.words)
    if (!longTextHasWord(query, word, description) && !hasWord(query, word, texts)) return false;
  return true;
}

/** Where the query matches a Task with these labels, or null when it does not. */
export function matchTask(
  query: TaskQuery,
  task: MatchableTask,
  labels: readonly MatchableTaskLabel[],
): TaskMatch | null {
  const names = labels.map(({ name }) => name);
  const inDescription = !taskHasWords(query, task, names);
  if (inDescription && !taskDescriptionHasOtherWords(query, task, names)) return null;
  const { words } = query;
  const texts = listedTexts(task, names);
  return {
    identifier: locateWords(words, identifierOf(task)),
    title: locateWords(words, task.title),
    labels: labels
      .map(({ id, name }) => ({ labelId: id, ranges: locateWords(words, name) }))
      .filter(({ ranges }) => ranges.length > 0),
    description: inDescription
      ? describeMatch(
          query,
          task,
          words.filter((word) => !hasWord(query, word, texts)),
        )
      : null,
  };
}

const BLANK = /\p{White_Space}+/u;

/** Where the first whole word from `cut` on starts, or `cut` itself when no white space comes before `hit`. */
function wordStartFrom(source: string, cut: number, hit: number): number {
  if (BLANK.test(source.charAt(cut - 1)) && !BLANK.test(source.charAt(cut))) return cut;
  const blank = BLANK.exec(source.slice(cut, hit));
  return blank ? characterStartFrom(source, cut + blank.index + blank[0].length) : cut;
}

/** The part of a description around the first word that only it has. */
function describeMatch(query: TaskQuery, task: MatchableTask, missing: readonly string[]) {
  const description = descriptionOf(task);
  const { source } = description;
  const hit = missing
    .map((word) => findInLongText(query, word, description))
    .reduce((first, next) =>
      next.start < first.start || (next.start === first.start && next.offset < first.offset)
        ? next
        : first,
    );
  // Whole characters, so that the cut never splits one.
  const cut = characterStartFrom(source, Math.max(0, hit.start - SNIPPET_CONTEXT_BEFORE));
  const start = cut === 0 ? 0 : wordStartFrom(source, cut, hit.start);
  const end = characterStartUpTo(source, hit.end + SNIPPET_CONTEXT_AFTER);

  const shown = source.slice(start, end).replaceAll(/\p{White_Space}+/gu, " ");
  const atWord = BLANK.test(source.charAt(start - 1));
  const prefix = start === 0 ? "" : atWord ? `${ELLIPSIS} ` : ELLIPSIS;
  return {
    snippet: prefix + shown + (end < source.length ? ELLIPSIS : ""),
    ranges: locateWords(query.words, shown).map((range) => ({
      start: range.start + prefix.length,
      end: range.end + prefix.length,
    })),
  };
}
