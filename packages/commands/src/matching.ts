// fzf-style matcher for the Command palette (ADR-0065). It classifies a match into a tier and reports hit positions;
// ordering across items belongs to ranking.ts.

import {
  foldedRangeReader,
  foldText,
  hasEveryWord,
  hasWord,
  type SearchWords,
  searchWords,
  splitAtSpaces,
} from "./words.ts";

/** `label` is a match that needs the name of a label. It comes after every match of a title. */
export const MATCH_TIERS = ["exact", "prefix", "word-initial", "fuzzy", "label"] as const;
export type MatchTier = (typeof MATCH_TIERS)[number];

/** What one text can give. Only an item has labels. */
export type TextMatchTier = Exclude<MatchTier, "label">;

export interface MatchResult {
  readonly tier: TextMatchTier;
  /** Alignment quality within a tier: boundary and consecutive hits score higher, gaps lower. */
  readonly score: number;
  /** UTF-16 indices into the matched text, ascending. */
  readonly positions: readonly number[];
}

/** Which field of an item produced its best match: the title, or the search term at this index. */
export type MatchField = "title" | { readonly term: number };

/** A label that holds words of the query, by its index in `wordMatch.labels`. */
export interface LabelMatch {
  readonly index: number;
  /** UTF-16 indices into the name of the label, ascending. */
  readonly positions: readonly number[];
}

interface TextItemMatch extends MatchResult {
  readonly field: MatchField;
  readonly labels?: undefined;
}

/** The title and these labels hold the words together. `positions` are in the title. */
interface LabelItemMatch extends Omit<MatchResult, "tier"> {
  readonly tier: "label";
  readonly field: "title";
  readonly labels: readonly LabelMatch[];
}

export type ItemMatch = TextItemMatch | LabelItemMatch;

/**
 * Finds an item only when every word of the query is in its title or in one of these labels. Nothing is
 * matched by scattered letters, which a long title nearly always holds.
 */
export interface WordMatch<L extends { readonly name: string } = { readonly name: string }> {
  readonly labels: readonly L[];
}

export interface MatchableItem {
  readonly title: string;
  readonly searchTerms?: readonly string[] | undefined;
  /** Takes the place of fuzzy matching and of `searchTerms`. */
  readonly wordMatch?: WordMatch | undefined;
}

const SCORE_MATCH = 16;
const SCORE_GAP_START = -3;
const SCORE_GAP_EXTENSION = -1;
const BONUS_BOUNDARY = 8;
const BONUS_BOUNDARY_WHITE = 10;
const BONUS_BOUNDARY_PATH = 9;
const BONUS_CAMEL = 7;
const BONUS_CONSECUTIVE = -(SCORE_GAP_START + SCORE_GAP_EXTENSION);
const BONUS_FIRST_CHAR_MULTIPLIER = 2;

const TIER_RANK: Readonly<Record<MatchTier, number>> = {
  exact: 0,
  prefix: 1,
  "word-initial": 2,
  fuzzy: 3,
  label: 4,
};

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

const CHAR_WHITE = 0;
const CHAR_PATH = 1;
const CHAR_DELIMITER = 2;
const CHAR_LOWER = 3;
const CHAR_UPPER = 4;
const CHAR_DIGIT = 5;
const CHAR_LETTER = 6;

const ASCII_CLASS = new Uint8Array(128).fill(CHAR_LETTER);
for (const code of [32, 9, 10, 13]) ASCII_CLASS[code] = CHAR_WHITE;
ASCII_CLASS[47] = CHAR_PATH;
ASCII_CLASS[92] = CHAR_PATH;
for (const char of "-_.:,;#@()[]") ASCII_CLASS[char.charCodeAt(0)] = CHAR_DELIMITER;
for (let code = 97; code <= 122; code += 1) ASCII_CLASS[code] = CHAR_LOWER;
for (let code = 65; code <= 90; code += 1) ASCII_CLASS[code] = CHAR_UPPER;
for (let code = 48; code <= 57; code += 1) ASCII_CLASS[code] = CHAR_DIGIT;

/** Ascending order of tiers: exact first, label last. */
export function compareMatchTiers(a: MatchTier, b: MatchTier): number {
  return TIER_RANK[a] - TIER_RANK[b];
}

/** Best match first: the tier, then the alignment. */
export function compareMatches(
  a: { readonly tier: MatchTier; readonly score: number },
  b: { readonly tier: MatchTier; readonly score: number },
): number {
  return compareMatchTiers(a.tier, b.tier) || b.score - a.score;
}

/**
 * Canonical query form used for matching and for Palette memory keys. Folding goes further than this, so the
 * keys that are stored would not be found with it.
 */
export function normalizeQuery(query: string): string {
  return splitAtSpaces(query.normalize("NFKC").toLowerCase()).join(" ");
}

/** A query normalized once and reused across many items. */
export interface PreparedQuery extends SearchWords {
  readonly normalized: string;
  /** Normalized query without whitespace, used for word-initial and fuzzy matching. */
  readonly needle: string;
  readonly cjk: boolean;
  /** The query as `foldText` leaves it, with single spaces. */
  readonly folded: string;
}

export function prepareQuery(query: string): PreparedQuery {
  const normalized = normalizeQuery(query);
  return {
    normalized,
    needle: normalized.replaceAll(" ", ""),
    cjk: CJK.test(normalized),
    folded: splitAtSpaces(foldText(query)).join(" "),
    ...searchWords(query),
  };
}

/** Matches a query against one text. The query is normalized here; the text is compared case-insensitively. */
export function matchText(query: string | PreparedQuery, text: string): MatchResult | null {
  const prepared = typeof query === "string" ? prepareQuery(query) : query;
  const { normalized, needle, cjk } = prepared;
  if (normalized === "") return { tier: "prefix", score: 0, positions: [] };
  // CJK text has no word initials, so each word has to be there as it is.
  if (cjk) return matchWords(prepared, text);
  const lower = lowerPreservingLength(text);
  if (lower === normalized) return contiguous("exact", text, 0, normalized.length);
  if (lower.startsWith(normalized)) return contiguous("prefix", text, 0, normalized.length);
  if (needle.length === 1) return matchSingleChar(needle, text, lower);

  if (!isSubsequence(needle, lower)) return null;
  const boundaries = boundaryBonuses(text);
  const initials = matchWordRuns(needle, lower, boundaries);
  if (initials)
    return { tier: "word-initial", score: scorePositions(initials, text), positions: initials };
  return alignFuzzy(needle, lower, boundaries);
}

/** Fast path for single-code-unit needles: avoids boundary table allocation and DP matrix setup. */
function matchSingleChar(needle: string, text: string, lower: string): MatchResult | null {
  const first = lower.indexOf(needle);
  if (first < 0) return null;
  for (let index = first; index >= 0; index = lower.indexOf(needle, index + 1)) {
    const bonus = bonusAt(text, index);
    if (bonus > 0) {
      return {
        tier: "word-initial",
        score: SCORE_MATCH + bonus * BONUS_FIRST_CHAR_MULTIPLIER,
        positions: [index],
      };
    }
  }
  return { tier: "fuzzy", score: SCORE_MATCH, positions: [first] };
}

/** Best match across an item's title and search terms; the title wins ties so highlights stay on the visible label. */
export function matchItem(query: string | PreparedQuery, item: MatchableItem): ItemMatch | null {
  const prepared = typeof query === "string" ? prepareQuery(query) : query;
  if (item.wordMatch) return matchItemByWords(prepared, item.title, item.wordMatch.labels);
  let best: TextItemMatch | null = null;
  const title = matchText(prepared, item.title);
  if (title) best = { ...title, field: "title" };
  const terms = item.searchTerms;
  if (terms && terms.length > 0) {
    for (let index = 0; index < terms.length; index += 1) {
      const result = matchText(prepared, terms[index] ?? "");
      if (result && (best === null || isBetter(result, best)))
        best = { ...result, field: { term: index } };
    }
  }
  return best;
}

function isBetter(candidate: MatchResult, current: MatchResult): boolean {
  const tier = compareMatchTiers(candidate.tier, current.tier);
  return tier < 0 || (tier === 0 && candidate.score > current.score);
}

function contiguous(tier: TextMatchTier, text: string, start: number, length: number): MatchResult {
  const positions: number[] = [];
  for (let index = 0; index < length; index += 1) positions.push(start + index);
  return { tier, score: scorePositions(positions, text), positions };
}

/** Every word of the query somewhere in the text, in any order. */
function matchWords(query: PreparedQuery, text: string): MatchResult | null {
  if (!hasEveryWord(query, [text])) return null;
  const folded = foldText(text);
  const { positions, atWordStarts } = placeWords(query.words, text, folded);
  const tier =
    folded === query.folded
      ? "exact"
      : folded.startsWith(query.folded)
        ? "prefix"
        : atWordStarts
          ? "word-initial"
          : "fuzzy";
  return { tier, score: scorePositions(positions, text), positions };
}

/** Where to mark each word that the text holds: once, and at the start of a word when it is at one. */
function placeWords(words: readonly string[], text: string, folded: string) {
  const rangeOf = foldedRangeReader(text);
  const marked = new Set<number>();
  let atWordStarts = true;
  for (const word of words) {
    const first = folded.indexOf(word);
    if (first < 0) continue;
    let at = first;
    while (at >= 0 && bonusAt(text, rangeOf(at, at + word.length).start) === 0)
      at = folded.indexOf(word, at + 1);
    if (at < 0) atWordStarts = false;
    const { start, end } = rangeOf(at < 0 ? first : at, (at < 0 ? first : at) + word.length);
    for (let index = start; index < end; index += 1) marked.add(index);
  }
  return { positions: [...marked].sort((a, b) => a - b), atWordStarts };
}

function matchItemByWords(
  query: PreparedQuery,
  title: string,
  labels: WordMatch["labels"],
): ItemMatch | null {
  const names = labels.map(({ name }) => name);
  if (!hasEveryWord(query, [title, ...names])) return null;
  const match = matchWords(query, title);
  if (match) return { ...match, field: "title" };

  const needed = new Set(
    query.words
      .filter((word) => !hasWord(query, word, [title]))
      .map((word) => names.findIndex((name) => hasWord(query, word, [name]))),
  );
  const { positions } = placeWords(query.words, title, foldText(title));
  let score = scorePositions(positions, title);
  // In the order of the labels, so a match against only these names the same ones.
  const matched = [...needed]
    .sort((a, b) => a - b)
    .map((index): LabelMatch => {
      const name = labels[index]?.name ?? "";
      const inLabel = placeWords(query.words, name, foldText(name)).positions;
      score += scorePositions(inLabel, name);
      return { index, positions: inLabel };
    });
  return { tier: "label", score, positions, field: "title", labels: matched };
}

/** Lowercases per code unit so indices stay aligned with the original text. */
function lowerPreservingLength(text: string): string {
  const lower = text.toLowerCase();
  if (lower.length === text.length) return lower;
  let out = "";
  for (const char of text) {
    const folded = char.toLowerCase();
    out += folded.length === char.length ? folded : char;
  }
  return out;
}

function isSubsequence(needle: string, haystack: string): boolean {
  let from = 0;
  for (let index = 0; index < needle.length; index += 1) {
    const code = needle.charCodeAt(index);
    let found = -1;
    for (let cursor = from; cursor < haystack.length; cursor += 1) {
      if (haystack.charCodeAt(cursor) === code) {
        found = cursor;
        break;
      }
    }
    if (found < 0) return false;
    from = found + 1;
  }
  return true;
}

let bonusBuffer = new Int8Array(256);

/** Bonus for a hit at each index: positive at word starts (after whitespace, delimiters, path separators, camelCase). */
function boundaryBonuses(text: string): Int8Array {
  const length = text.length;
  if (bonusBuffer.length < length) bonusBuffer = new Int8Array(length);
  const bonuses = bonusBuffer;
  for (let index = 0; index < length; index += 1) bonuses[index] = bonusAt(text, index);
  return bonuses;
}

function bonusAt(text: string, index: number): number {
  const own = classOf(text.charCodeAt(index));
  if (own === CHAR_WHITE || own === CHAR_PATH || own === CHAR_DELIMITER) return 0;
  if (index === 0) return BONUS_BOUNDARY_WHITE;
  const previous = classOf(text.charCodeAt(index - 1));
  if (previous === CHAR_WHITE) return BONUS_BOUNDARY_WHITE;
  if (previous === CHAR_PATH) return BONUS_BOUNDARY_PATH;
  if (previous === CHAR_DELIMITER) return BONUS_BOUNDARY;
  if ((previous === CHAR_LOWER || previous === CHAR_DIGIT) && own === CHAR_UPPER)
    return BONUS_CAMEL;
  return 0;
}

/** Character class by UTF-16 code unit; non-ASCII letters (including CJK) are plain word characters. */
function classOf(code: number): number {
  if (code < 128) return ASCII_CLASS[code]!;
  return code === 0x3000 ? CHAR_WHITE : CHAR_LETTER;
}

/**
 * Splits the needle into runs where each run starts at a word boundary and continues contiguously.
 * Backtracks over run starts; memoized on (needle index, text index) so the search stays O(n * m).
 */
function matchWordRuns(needle: string, lower: string, boundaries: Int8Array): number[] | null {
  let failed: Set<number> | null = null;
  const positions: number[] = [];
  const width = lower.length + 1;

  const startRun = (needleIndex: number, from: number): boolean => {
    if (needleIndex === needle.length) return true;
    const key = needleIndex * width + from;
    if (failed?.has(key)) return false;
    for (let start = from; start < lower.length; start += 1) {
      if (lower.charCodeAt(start) !== needle.charCodeAt(needleIndex) || boundaries[start] === 0)
        continue;
      // Extend the run as far as possible, then try shorter runs on failure.
      let length = 1;
      while (
        needleIndex + length < needle.length &&
        start + length < lower.length &&
        lower.charCodeAt(start + length) === needle.charCodeAt(needleIndex + length)
      ) {
        length += 1;
      }
      for (let take = length; take >= 1; take -= 1) {
        for (let offset = 0; offset < take; offset += 1) positions.push(start + offset);
        if (startRun(needleIndex + take, start + take)) return true;
        positions.length -= take;
      }
    }
    failed ??= new Set();
    failed.add(key);
    return false;
  };

  return startRun(0, 0) ? positions : null;
}

function scorePositions(positions: readonly number[], text: string): number {
  let score = 0;
  let previous = -2;
  for (let index = 0; index < positions.length; index += 1) {
    const position = positions[index] ?? 0;
    const bonus = bonusAt(text, position);
    score += SCORE_MATCH + (index === 0 ? bonus * BONUS_FIRST_CHAR_MULTIPLIER : bonus);
    if (index > 0) {
      const gap = position - previous - 1;
      score += gap === 0 ? BONUS_CONSECUTIVE : SCORE_GAP_START + SCORE_GAP_EXTENSION * (gap - 1);
    }
    previous = position;
  }
  return score;
}

// Alignment buffers reused across calls (matching is synchronous), grown on demand to avoid per-item allocation.
let scoreBuffer = new Float64Array(256);
let fromBuffer = new Int32Array(256);

/** Smith-Waterman style alignment (fzf v2): the highest-scoring subsequence alignment and its positions. */
function alignFuzzy(needle: string, lower: string, boundaries: Int8Array): MatchResult | null {
  const rows = needle.length;
  const cols = lower.length;
  const none = Number.NEGATIVE_INFINITY;
  const size = rows * cols;
  if (scoreBuffer.length < size) {
    scoreBuffer = new Float64Array(size);
    fromBuffer = new Int32Array(size);
  }
  const score = scoreBuffer;
  const from = fromBuffer;
  score.fill(none, 0, size);
  // For each cell, the column of the previous needle character's hit, or -1 for the first row.
  from.fill(-1, 0, size);

  for (let row = 0; row < rows; row += 1) {
    const code = needle.charCodeAt(row);
    const previousRow = (row - 1) * cols;
    let carry = none;
    let carryColumn = -1;
    for (let col = row; col < cols; col += 1) {
      if (row > 0 && col >= 2) {
        const opened = score[previousRow + col - 2]! + SCORE_GAP_START;
        const extended = carry + SCORE_GAP_EXTENSION;
        if (opened >= extended) {
          carry = opened;
          carryColumn = col - 2;
        } else {
          carry = extended;
        }
      }
      if (lower.charCodeAt(col) !== code) continue;
      const bonus = boundaries[col]!;
      const cell = row * cols + col;
      if (row === 0) {
        score[cell] = SCORE_MATCH + bonus * BONUS_FIRST_CHAR_MULTIPLIER;
        continue;
      }
      const diagonal = score[previousRow + col - 1]! + BONUS_CONSECUTIVE;
      const best = Math.max(diagonal, carry);
      if (best === none) continue;
      score[cell] = best + SCORE_MATCH + bonus;
      from[cell] = diagonal >= carry ? col - 1 : carryColumn;
    }
  }

  let bestColumn = -1;
  let bestScore = none;
  const lastRow = (rows - 1) * cols;
  for (let col = rows - 1; col < cols; col += 1) {
    const value = score[lastRow + col]!;
    if (value > bestScore) {
      bestScore = value;
      bestColumn = col;
    }
  }
  if (bestColumn < 0) return null;

  const positions = Array.from<number>({ length: rows });
  let column = bestColumn;
  for (let row = rows - 1; row >= 0; row -= 1) {
    positions[row] = column;
    column = from[row * cols + column] ?? -1;
  }
  return { tier: "fuzzy", score: bestScore, positions };
}
