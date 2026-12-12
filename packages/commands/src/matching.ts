// fzf-style matcher for the Command palette (ADR-0065). It classifies a match into a tier and reports hit positions;
// ordering across items belongs to ranking.ts.

export const MATCH_TIERS = ["exact", "prefix", "word-initial", "fuzzy"] as const;
export type MatchTier = (typeof MATCH_TIERS)[number];

export interface MatchResult {
  readonly tier: MatchTier;
  /** Alignment quality within a tier: boundary and consecutive hits score higher, gaps lower. */
  readonly score: number;
  /** UTF-16 indices into the matched text, ascending. */
  readonly positions: readonly number[];
}

/** Which field of an item produced its best match: the title, or the search term at this index. */
export type MatchField = "title" | { readonly term: number };

export interface ItemMatch extends MatchResult {
  readonly field: MatchField;
}

export interface MatchableItem {
  readonly title: string;
  readonly searchTerms?: readonly string[] | undefined;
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
};

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const DELIMITER_CODES = new Set("-_.:,;#@()[]".split("").map((char) => char.charCodeAt(0)));

/** Ascending order of tiers: exact first, fuzzy last. */
export function compareMatchTiers(a: MatchTier, b: MatchTier): number {
  return TIER_RANK[a] - TIER_RANK[b];
}

/** Canonical query form used for matching and for Palette memory keys. */
export function normalizeQuery(query: string): string {
  return query.normalize("NFKC").toLowerCase().trim().replaceAll(/\s+/gu, " ");
}

/** A query normalized once and reused across many items. */
export interface PreparedQuery {
  readonly normalized: string;
  /** Normalized query without whitespace, used for word-initial and fuzzy matching. */
  readonly needle: string;
  readonly cjk: boolean;
}

export function prepareQuery(query: string): PreparedQuery {
  const normalized = normalizeQuery(query);
  return { normalized, needle: normalized.replaceAll(" ", ""), cjk: CJK.test(normalized) };
}

/** Matches a query against one text. The query is normalized here; the text is compared case-insensitively. */
export function matchText(query: string | PreparedQuery, text: string): MatchResult | null {
  const { normalized, needle, cjk } = typeof query === "string" ? prepareQuery(query) : query;
  if (normalized === "") return { tier: "prefix", score: 0, positions: [] };
  const lower = lowerPreservingLength(text);
  if (lower === normalized) return contiguous("exact", text, 0, normalized.length);
  if (lower.startsWith(normalized)) return contiguous("prefix", text, 0, normalized.length);
  if (cjk) return matchSubstring(normalized, text, lower);

  if (!isSubsequence(needle, lower)) return null;
  const boundaries = boundaryBonuses(text);
  const initials = matchWordRuns(needle, lower, boundaries);
  if (initials)
    return { tier: "word-initial", score: scorePositions(initials, text), positions: initials };
  return alignFuzzy(needle, lower, boundaries);
}

/** Best match across an item's title and search terms; the title wins ties so highlights stay on the visible label. */
export function matchItem(query: string | PreparedQuery, item: MatchableItem): ItemMatch | null {
  const prepared = typeof query === "string" ? prepareQuery(query) : query;
  let best: ItemMatch | null = null;
  const title = matchText(prepared, item.title);
  if (title) best = { ...title, field: "title" };
  const terms = item.searchTerms ?? [];
  for (let index = 0; index < terms.length; index += 1) {
    const result = matchText(prepared, terms[index] ?? "");
    if (result && (best === null || isBetter(result, best)))
      best = { ...result, field: { term: index } };
  }
  return best;
}

function isBetter(candidate: MatchResult, current: MatchResult): boolean {
  const tier = compareMatchTiers(candidate.tier, current.tier);
  return tier < 0 || (tier === 0 && candidate.score > current.score);
}

function contiguous(tier: MatchTier, text: string, start: number, length: number): MatchResult {
  const positions = Array.from({ length }, (_, index) => start + index);
  return { tier, score: scorePositions(positions, text), positions };
}

function matchSubstring(needle: string, text: string, lower: string): MatchResult | null {
  const start = lower.indexOf(needle);
  if (start < 0) return null;
  const tier = bonusAt(text, start) > 0 ? "word-initial" : "fuzzy";
  const positions = Array.from({ length: needle.length }, (_, index) => start + index);
  return { tier, score: scorePositions(positions, text), positions };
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
  for (const char of needle) {
    const found = haystack.indexOf(char, from);
    if (found < 0) return false;
    from = found + char.length;
  }
  return true;
}

/** Bonus for a hit at each index: positive at word starts (after whitespace, delimiters, path separators, camelCase). */
function boundaryBonuses(text: string): Int8Array {
  const bonuses = new Int8Array(text.length);
  for (let index = 0; index < text.length; index += 1) bonuses[index] = bonusAt(text, index);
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

const CHAR_WHITE = 0;
const CHAR_PATH = 1;
const CHAR_DELIMITER = 2;
const CHAR_LOWER = 3;
const CHAR_UPPER = 4;
const CHAR_DIGIT = 5;
const CHAR_LETTER = 6;

/** Character class by UTF-16 code unit; non-ASCII letters (including CJK) are plain word characters. */
function classOf(code: number): number {
  if (code === 32 || code === 9 || code === 10 || code === 13 || code === 0x3000) return CHAR_WHITE;
  if (code === 47 || code === 92) return CHAR_PATH;
  if (DELIMITER_CODES.has(code)) return CHAR_DELIMITER;
  if (code >= 97 && code <= 122) return CHAR_LOWER;
  if (code >= 65 && code <= 90) return CHAR_UPPER;
  if (code >= 48 && code <= 57) return CHAR_DIGIT;
  return CHAR_LETTER;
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
