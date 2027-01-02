// Finding words in a text, whatever their case or width (Design Decision 0281, ADR-0065). The Task rule of
// `@sigo/tasks` and the palette matcher both decide with `hasEveryWord`, so a list and the palette cannot disagree.

/** UTF-16 offsets into the text as it is shown, not into its folded form. */
export interface TextRange {
  readonly start: number;
  readonly end: number;
}

/** ASCII, and the common Han, Kana and Hangul characters. Most texts hold nothing else. */
const ONLY_CASE_CHANGES =
  /^[\0-\x7f\u3001-\u3029\u3041-\u3096\u30a1-\u30fe\u4e00-\u9fff\uac00-\ud7a3]*$/;

/**
 * The form in which texts are compared. A final sigma depends on its neighbors, so it becomes a plain one. Some
 * letters have a character together with their mark only in lower case, so the marks are joined again at the end.
 * That makes the form of a folded text the text itself, and a query may come here normalized or not.
 */
export function foldText(text: string): string {
  if (ONLY_CASE_CHANGES.test(text)) return text.toLowerCase();
  const lower = text.normalize("NFKC").toLowerCase().replaceAll("\u03c2", "\u03c3");
  return lower.normalize("NFKC");
}

const WHITE_SPACE = /\p{White_Space}+/u;

/** The parts of a text between white space, in order. Every query is split here. */
export function splitAtSpaces(text: string): string[] {
  return text.split(WHITE_SPACE).filter((part) => part !== "");
}

// Characters that folding leaves alone, apart from the case of ASCII letters, the width of ASCII digits and
// punctuation, and the three dots that an ellipsis becomes. Of the emoji, those that start with \ud83c or \ud83e
// are in pairs of their own, because a few of these change.
const PLAIN =
  "[\\ufe0f\\0-\\x7f\\xa0\\xa7\\xab\\xb0\\xb1\\xb7\\xbb\\xd7\\xdf-\\xff\\u0430-\\u045f\\u2010\\u2012-\\u2016\\u2018-\\u2022\\u2026\\u2190-\\u21ff\\u2500-\\u27bf\\u3000-\\u3029\\u3041-\\u3096\\u30a1-\\u30fe\\u3400-\\u4dbf\\u4e00-\\u9fff\\uac00-\\ud7a3\\udc00-\\udfff\\ud83d\\uff01-\\uff20\\uff3b-\\uff40\\uff5b-\\uff5e\\u200d]";
// Sixteen at a time takes half as long as one by one. This is most of what the first search of a text costs.
const PLAIN_RUN = new RegExp(`(?:${PLAIN.repeat(16)})*${PLAIN}*`, "y");
const PLAIN_PAIRS = /(?:\ud83c(?![\udd00-\udd9f\ude00-\ude5f])|\ud83e(?![\udff0-\udff9]))+/y;

/** Nearly every text is plain. Searching it as it is saves folding it, which costs more. */
export function isPlainText(text: string): boolean {
  let at = 0;
  while (at < text.length) {
    PLAIN_RUN.lastIndex = at;
    PLAIN_RUN.test(text);
    at = PLAIN_RUN.lastIndex;
    if (at === text.length) return true;
    PLAIN_PAIRS.lastIndex = at;
    if (!PLAIN_PAIRS.test(text)) return false;
    at = PLAIN_PAIRS.lastIndex;
  }
  return true;
}

/** The different words of a query, folded, and what finds each of them. */
export interface SearchWords {
  readonly words: readonly string[];
  /** Finds a word in a plain text as it was written. A few words have nothing. */
  readonly patterns: ReadonlyMap<string, WordPatterns>;
}

/**
 * The same pattern twice. V8 compiles a pattern for the first text that it meets, and one that met a title first
 * takes five times as long for descriptions. The two are written differently, because equal ones share their code.
 */
interface WordPatterns {
  readonly inShort: RegExp;
  readonly inLong: RegExp;
}

export function searchWords(query: string): SearchWords {
  const words = [...new Set(splitAtSpaces(foldText(query)))];
  const patterns = new Map<string, WordPatterns>();
  for (const word of words) {
    const source = wordPattern(word);
    if (source !== undefined)
      patterns.set(word, {
        inShort: new RegExp(source, "i"),
        inLong: new RegExp(`(?:${source})`, "i"),
      });
  }
  return { words, patterns };
}

const DOT = "[.\uff0e]";
const ELLIPSIS_CHARACTER = "\u2026";
// The pattern of a run of dots grows with each one.
const LONGEST_DOTS = 8;

function wordPattern(folded: string): string | undefined {
  const parts = folded.split(/(\.+)/);
  if (parts.some((part) => part.startsWith(".") && part.length > LONGEST_DOTS)) return undefined;
  const source = parts.map((part, index) => {
    if (!part.startsWith(".")) return part.replaceAll(/[!-@[-`{-~]/g, punctuationPattern);
    const starts = parts.slice(0, index).join("") === "";
    return dotsPattern(part.length, starts || parts.slice(index + 1).join("") === "", starts);
  });
  return source.join("");
}

function punctuationPattern(character: string): string {
  const fullWidth = String.fromCharCode(character.charCodeAt(0) + 0xfee0);
  return /[0-9]/.test(character) ? `[${character}${fullWidth}]` : `[\\${character}${fullWidth}]`;
}

/**
 * So many dots, of which an ellipsis is three. At the edge of a word they may be a part of an ellipsis. Those at the
 * start are counted from the word outwards.
 */
function dotsPattern(count: number, atEdge: boolean, outwards: boolean): string {
  if (count <= 0) return "";
  const join = (dots: string, rest: string) => (outwards ? rest + dots : dots + rest);
  const dot = join(DOT, dotsPattern(count - 1, atEdge, outwards));
  if (count < 3 && !atEdge) return dot;
  return `(?:${dot}|${join(ELLIPSIS_CHARACTER, dotsPattern(count - 3, atEdge, outwards))})`;
}

// The few titles and names that are not plain. They are read again for every query, and folding costs more.
const foldedShortTexts = new Map<string, string>();
const MOST_FOLDED_SHORT_TEXTS = 20_000;

function foldShortText(text: string): string {
  let folded = foldedShortTexts.get(text);
  if (folded === undefined) {
    if (foldedShortTexts.size >= MOST_FOLDED_SHORT_TEXTS) foldedShortTexts.clear();
    folded = foldText(text);
    foldedShortTexts.set(text, folded);
  }
  return folded;
}

/** Whether one of these short texts, such as a title and names, has the word. */
export function hasWord(search: SearchWords, word: string, texts: readonly string[]): boolean {
  const pattern = search.patterns.get(word)?.inShort;
  // A list asks this of every Task for every query. A loop leaves nothing to collect.
  for (const text of texts)
    if (pattern && isPlainText(text) ? pattern.test(text) : foldShortText(text).includes(word))
      return true;
  return false;
}

/** The rule: every word is in one of the texts, in any order. */
export function hasEveryWord(search: SearchWords, texts: readonly string[]): boolean {
  for (const word of search.words) if (!hasWord(search, word, texts)) return false;
  return true;
}

/** A long text, and its folded form unless it is plain. Finding that out costs more than a search, so keep it. */
export interface LongText {
  readonly source: string;
  readonly folded: string | null;
}

export function longText(source: string): LongText {
  return { source, folded: isPlainText(source) ? null : foldText(source) };
}

export function longTextHasWord(
  search: SearchWords,
  word: string,
  { source, folded }: LongText,
): boolean {
  if (folded !== null) return folded.includes(word);
  return search.patterns.get(word)?.inLong.test(source) ?? foldText(source).includes(word);
}

/** The whole characters at the first place of a word that the text has, and where in them it starts once folded. */
export function findInLongText(
  search: SearchWords,
  word: string,
  { source, folded }: LongText,
): TextRange & { readonly offset: number } {
  const hit = folded === null ? search.patterns.get(word)?.inLong.exec(source) : undefined;
  let range: TextRange;
  if (hit) {
    range = { start: hit.index, end: hit.index + hit[0].length };
  } else {
    const at = (folded ?? foldText(source)).indexOf(word);
    range = foldedRangeOf(source, at, at + word.length);
  }
  const start = characterStartUpTo(source, range.start);
  const end = characterStartFrom(source, range.end);
  return { start, end, offset: foldText(source.slice(start, end)).indexOf(word) };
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

const PIECE_LENGTH = 1024;

/** The same for one range of a long text. It only counts up to the range, and aligns the pieces at its ends. */
function foldedRangeOf(source: string, start: number, end: number): TextRange {
  let from = 0;
  let foldedFrom = 0;
  let sourceStart: number | undefined;
  while (from < source.length) {
    const to = characterStartFrom(source, from + PIECE_LENGTH);
    const piece = source.slice(from, to);
    const keepsUnits = isPlainText(piece) && !SHIFTS_UNITS.test(piece);
    const foldedTo = foldedFrom + (keepsUnits ? piece : foldText(piece)).length;
    const inPiece = (foldedStart: number, foldedEnd: number) =>
      foldedRangeReader(piece)(foldedStart - foldedFrom, foldedEnd - foldedFrom);
    if (sourceStart === undefined && start < foldedTo)
      sourceStart = from + inPiece(start, start + 1).start;
    if (sourceStart !== undefined && end <= foldedTo)
      return { start: sourceStart, end: from + inPiece(end - 1, end).end };
    from = to;
    foldedFrom = foldedTo;
  }
  return { start: sourceStart ?? source.length, end: source.length };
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
function alignFolded(source: string): {
  readonly starts: number[];
  readonly ends: number[];
} {
  const starts: number[] = [];
  const ends: number[] = [];
  for (let start = 0; start < source.length;) {
    const end = characterStartFrom(source, start + 1);
    const { length } = foldText(source.slice(start, end));
    for (let unit = 0; unit < length; unit += 1) {
      starts.push(start);
      ends.push(end);
    }
    start = end;
  }
  return { starts, ends };
}

/** The first place from `index` on where a whole character starts, with its marks, or the end of the text. */
export function characterStartFrom(source: string, index: number): number {
  let start = index;
  while (start < source.length && !startsCharacter(source, start)) start += 1;
  return Math.min(start, source.length);
}

/** The last place up to `index` where a whole character starts, or the end of the text. */
export function characterStartUpTo(source: string, index: number): number {
  if (index >= source.length) return source.length;
  let start = index;
  while (start > 0 && !startsCharacter(source, start)) start -= 1;
  return start;
}

function startsCharacter(source: string, index: number): boolean {
  if (index === 0) return true;
  const code = source.charCodeAt(index);
  if (code < 0x300 || (code >= 0x3400 && code <= 0x9fff)) return true;
  // The second half of a pair.
  if (code >= 0xdc00 && code <= 0xdfff && (source.codePointAt(index - 1) ?? 0) > 0xffff)
    return false;
  // Half-width and standalone letters join only when what they fold to does.
  return !JOINS_PREVIOUS.test(foldText(String.fromCodePoint(source.codePointAt(index) ?? 0)));
}
