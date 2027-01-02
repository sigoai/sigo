import type { TaskRow } from "../contract/tasks.ts";

// The one rule for finding a Task by text (Design Decision 0279, ADR-0065). Every word of the query must
// appear, in any order, in the number, the title and the names of the labels taken together. A Task that
// needs its description for that is in the second circle and counted apart.
// `contexts/tasks/fixtures/match-tasks.json` holds the cases that this and `TaskQuery` of
// `sigo-workspace-replica` both pass.

interface TaskQueryWord {
  readonly folded: string;
  /** Finds the word in a plain text (see `isPlainText`) as it was written. */
  readonly pattern: RegExp;
  readonly hasDot: boolean;
}

/** The words of a query. There is always at least one. */
export interface TaskQuery {
  readonly words: readonly TaskQueryWord[];
}

export type MatchableTask = Pick<TaskRow, "identifier" | "number" | "title"> & {
  /** Left out where descriptions are not searched. */
  readonly descriptionMarkdown?: string | undefined;
};

export interface MatchableTaskLabel {
  readonly id: string;
  readonly name: string;
}

/** UTF-16 offsets into the text as it is shown, not into its folded form. */
export interface TextRange {
  readonly start: number;
  readonly end: number;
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

/** The form in which texts are compared. A final sigma depends on its neighbors, so it becomes a plain one. */
export function foldTaskText(text: string): string {
  return text.normalize("NFKC").toLowerCase().replaceAll("\u03c2", "\u03c3");
}

/** The words of `text`, or null when it has none and so asks for nothing. */
export function parseTaskQuery(text: string): TaskQuery | null {
  const words = new Set(foldTaskText(text).split(/\p{White_Space}+/u));
  words.delete("");
  if (words.size === 0) return null;
  return {
    words: [...words].map((folded) => ({
      folded,
      pattern: wordPattern(folded),
      hasDot: folded.includes("."),
    })),
  };
}

// Anything but characters that folding leaves alone, apart from the case of ASCII letters, the width of
// ASCII digits and punctuation, and the three dots that an ellipsis becomes.
const SPECIAL_CHARACTER =
  /[^\ufe0f\0-\x7f\xa0\xa7\xab\xb0\xb1\xb7\xbb\xd7\xdf-\xff\u0430-\u045f\u2010\u2012-\u2016\u2018-\u2022\u2026\u2190-\u21ff\u2500-\u27bf\u3000-\u3029\u3041-\u3096\u30a1-\u30fe\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7a3\udc00-\udfff\ud83c-\ud83e\uff01-\uff20\uff3b-\uff40\uff5b-\uff5e\u200d]|\ud83c[\udd00-\udd9f\ude00-\ude5f]|\ud83e[\udff0-\udff9]/;
const ELLIPSIS_CHARACTER = "\u2026";

/** Nearly every description is plain. Searching it as it is saves folding it, which costs more. */
export function isPlainText(text: string): boolean {
  return !SPECIAL_CHARACTER.test(text);
}

function wordPattern(folded: string): RegExp {
  const source = folded.replaceAll(/[!-@[-`{-~]/g, (character) => {
    const fullWidth = String.fromCharCode(character.charCodeAt(0) + 0xfee0);
    return /[0-9]/.test(character) ? `[${character}${fullWidth}]` : `[\\${character}${fullWidth}]`;
  });
  return new RegExp(source, "i");
}

interface FoldedTask {
  readonly identifier: string;
  readonly title: string;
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
    folded = { identifier: foldTaskText(identifierOf(task)), title: foldTaskText(task.title) };
    foldedTasks.set(task, folded);
  }
  return folded;
}

function identifierOf(task: MatchableTask): string {
  return task.identifier ?? (task.number === null ? "" : String(task.number));
}

/** Does ahead of a query what the first one does once for each row, so that the query only searches. */
export function prepareTaskSearch(task: MatchableTask): void {
  const folded = foldedTask(task);
  const source = task.descriptionMarkdown;
  if (source && !(folded.hasPlainDescription ??= isPlainText(source)))
    folded.description ??= foldTaskText(source);
}

/** The words that are not in the first circle: the number, the title and `foldedLabelNames`. */
export function wordsMissingFromTask(
  query: TaskQuery,
  task: MatchableTask,
  foldedLabelNames: readonly string[],
): readonly TaskQueryWord[] {
  const { identifier, title } = foldedTask(task);
  return query.words.filter(
    ({ folded }) =>
      !title.includes(folded) &&
      !identifier.includes(folded) &&
      !foldedLabelNames.some((name) => name.includes(folded)),
  );
}

export function taskDescriptionHasWords(
  task: MatchableTask,
  words: readonly TaskQueryWord[],
): boolean {
  const source = task.descriptionMarkdown;
  if (!source) return false;
  const folded = foldedTask(task);
  const plain = (folded.hasPlainDescription ??= isPlainText(source));
  return words.every((word) =>
    plain && !(word.hasDot && source.includes(ELLIPSIS_CHARACTER))
      ? word.pattern.test(source)
      : (folded.description ??= foldTaskText(source)).includes(word.folded),
  );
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
    labels.map(({ name }) => foldTaskText(name)),
  );
  if (missing.length > 0 && !taskDescriptionHasWords(task, missing)) return null;
  return {
    identifier: locateWords(query.words, identifierOf(task)),
    title: locateWords(query.words, task.title),
    labels: labels
      .map(({ id, name }) => ({ labelId: id, ranges: locateWords(query.words, name) }))
      .filter(({ ranges }) => ranges.length > 0),
    description:
      missing.length > 0
        ? describeMatch(query.words, missing, task.descriptionMarkdown ?? "")
        : null,
  };
}

/** The part of a description around the first word that only it has. */
function describeMatch(
  words: readonly TaskQueryWord[],
  missing: readonly TaskQueryWord[],
  source: string,
) {
  const folded = foldTaskText(source);
  const hits = missing.map((word) => ({
    at: folded.indexOf(word.folded),
    length: word.folded.length,
  }));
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

/** Every place in `source` that holds one of the words, as ranges of whole characters. */
function locateWords(words: readonly TaskQueryWord[], source: string): TextRange[] {
  const folded = foldTaskText(source);
  const hits: TextRange[] = [];
  for (const { folded: word } of words) {
    for (let at = folded.indexOf(word); at >= 0; at = folded.indexOf(word, at + 1))
      hits.push({ start: at, end: at + word.length });
  }
  if (hits.length === 0) return hits;
  const { starts, ends } = alignFolded(source);
  const ranges: { start: number; end: number }[] = [];
  for (const hit of hits.toSorted((a, b) => a.start - b.start)) {
    const start = starts[hit.start] ?? 0;
    const end = ends[hit.end - 1] ?? source.length;
    const last = ranges.at(-1);
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else ranges.push({ start, end });
  }
  return ranges;
}

// Marks, and the Hangul letters that end a syllable. Folding joins nothing else to the character before it,
// so a text can be folded one such cluster at a time.
const JOINS_PREVIOUS = /^[\p{M}\u1160-\u11ff]/u;

/** For each unit of the folded text, where the character that it came from starts and ends in `source`. */
function alignFolded(source: string): { readonly starts: number[]; readonly ends: number[] } {
  const starts: number[] = [];
  const ends: number[] = [];
  for (let start = 0; start < source.length;) {
    let end = nextCharacter(source, start);
    while (end < source.length && joinsPrevious(source, end)) end = nextCharacter(source, end);
    const { length } = foldTaskText(source.slice(start, end));
    for (let unit = 0; unit < length; unit += 1) {
      starts.push(start);
      ends.push(end);
    }
    start = end;
  }
  return { starts, ends };
}

function nextCharacter(source: string, index: number): number {
  return index + ((source.codePointAt(index) ?? 0) > 0xffff ? 2 : 1);
}

function joinsPrevious(source: string, index: number): boolean {
  const code = source.charCodeAt(index);
  if (code < 0x300 || (code >= 0x3400 && code <= 0x9fff)) return false;
  // Half-width and standalone letters join only when what they fold to does.
  return JOINS_PREVIOUS.test(foldTaskText(source.slice(index, nextCharacter(source, index))));
}
