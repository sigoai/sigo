// Finding words in a text, whatever their case or width (Design Decision 0281, ADR-0065). The Task rule of
// `@sigo/tasks` and the palette matcher both use these, so a list and the palette cannot disagree.

/** UTF-16 offsets into the text as it is shown, not into its folded form. */
export interface TextRange {
  readonly start: number;
  readonly end: number;
}

/** The form in which texts are compared. A final sigma depends on its neighbors, so it becomes a plain one. */
export function foldText(text: string): string {
  return text.normalize("NFKC").toLowerCase().replaceAll("\u03c2", "\u03c3");
}

/** The different words of a text, folded. */
export function splitWords(text: string): string[] {
  const words = new Set(foldText(text).split(/\p{White_Space}+/u));
  words.delete("");
  return [...words];
}

const NO_TEXTS: readonly string[] = [];

/**
 * The words that none of these folded texts holds. Without one, the texts together are a match. They come in two
 * lists, so that a caller that keeps both from one query to the next has nothing to put together.
 */
export function wordsMissingFrom(
  words: readonly string[],
  texts: readonly string[],
  moreTexts: readonly string[] = NO_TEXTS,
): readonly string[] {
  return words.filter(
    (word) =>
      !texts.some((text) => text.includes(word)) && !moreTexts.some((text) => text.includes(word)),
  );
}

// Anything but characters that folding leaves alone, apart from the case of ASCII letters, the width of
// ASCII digits and punctuation, and the three dots that an ellipsis becomes.
const SPECIAL_CHARACTER =
  /[^\ufe0f\0-\x7f\xa0\xa7\xab\xb0\xb1\xb7\xbb\xd7\xdf-\xff\u0430-\u045f\u2010\u2012-\u2016\u2018-\u2022\u2026\u2190-\u21ff\u2500-\u27bf\u3000-\u3029\u3041-\u3096\u30a1-\u30fe\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7a3\udc00-\udfff\ud83c-\ud83e\uff01-\uff20\uff3b-\uff40\uff5b-\uff5e\u200d]|\ud83c[\udd00-\udd9f\ude00-\ude5f]|\ud83e[\udff0-\udff9]/;

/** Nearly every text is plain. Searching it as it is saves folding it, which costs more. */
export function isPlainText(text: string): boolean {
  return !SPECIAL_CHARACTER.test(text);
}

// The plain characters that do not stay one unit: an ellipsis grows, and a variation selector joins.
const SHIFTS_UNITS = /\u2026|\ufe0f/;

/** Turns a range of the folded text into the range of whole characters in `source` that it came from. */
export function foldedRangeReader(source: string): (start: number, end: number) => TextRange {
  if (isPlainText(source) && !SHIFTS_UNITS.test(source)) return (start, end) => ({ start, end });
  const { starts, ends } = alignFolded(source);
  return (start, end) => ({
    start: starts[start] ?? 0,
    end: ends[end - 1] ?? source.length,
  });
}

/** Every place in `source` that holds one of the folded words. The ranges are in order and do not touch. */
export function locateWords(words: readonly string[], source: string): TextRange[] {
  const folded = foldText(source);
  const hits: TextRange[] = [];
  for (const word of words) {
    for (let at = folded.indexOf(word); at >= 0; at = folded.indexOf(word, at + 1))
      hits.push({ start: at, end: at + word.length });
  }
  if (hits.length === 0) return hits;
  const rangeOf = foldedRangeReader(source);
  const ranges: { start: number; end: number }[] = [];
  for (const hit of hits.toSorted((a, b) => a.start - b.start)) {
    const { start, end } = rangeOf(hit.start, hit.end);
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
export function alignFolded(source: string): {
  readonly starts: number[];
  readonly ends: number[];
} {
  const starts: number[] = [];
  const ends: number[] = [];
  for (let start = 0; start < source.length;) {
    let end = nextCharacter(source, start);
    while (end < source.length && joinsPrevious(source, end)) end = nextCharacter(source, end);
    const { length } = foldText(source.slice(start, end));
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
  return JOINS_PREVIOUS.test(foldText(source.slice(index, nextCharacter(source, index))));
}
