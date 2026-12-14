// Shared Intl.Segmenter tokenizer and snippet extractor for Document full-text search (ADR-0069, SIGO-797).
// Used identically by WorkspaceStore SQLite FTS5 (index + query) and client MiniSearch so CJK word
// segmentation, Latin diacritic folding, and prefix matching agree across server and offline search.

const wordSegmenter = new Intl.Segmenter("und", { granularity: "word" });

const NON_WORD_SPLIT = /[^\p{L}\p{N}]+/u;
const LATIN_COMBINING_DIACRITICS = /[\u0300-\u036f]/g;
const MAX_FTS5_QUERY_TOKENS = 16;

function normalizeSearchToken(raw: string): string {
  // Strip Latin combining marks only (U+0300..U+036F) so Japanese dakuten/handakuten stay intact.
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(LATIN_COMBINING_DIACRITICS, "")
    .normalize("NFC");
}

/**
 * Splits text into normalized word tokens using `Intl.Segmenter` (`granularity: "word"`).
 * Handles Chinese, Japanese (Kanji/Hiragana/Katakana), Korean, Latin, and mixed text identically
 * across Node/Workers and Chromium.
 */
export function tokenizeDocumentSearchText(text: string): string[] {
  if (text.trim().length === 0) return [];
  const normalized = text.normalize("NFKC");
  const tokens: string[] = [];
  for (const part of wordSegmenter.segment(normalized)) {
    if (!part.isWordLike) continue;
    for (const piece of part.segment.split(NON_WORD_SPLIT)) {
      if (piece.length === 0) continue;
      const token = normalizeSearchToken(piece);
      if (token.length > 0) tokens.push(token);
    }
  }
  return tokens;
}

/** Produces a space-separated token string for SQLite FTS5 indexing (`document_search`). */
export function segmentDocumentSearchText(text: string): string {
  return tokenizeDocumentSearchText(text).join(" ");
}

/**
 * Builds a safe FTS5 `MATCH` expression from a raw user query using the shared tokenizer.
 * Every token is double-quoted with a trailing `*` prefix wildcard so FTS5 operators (`AND`, `OR`,
 * `NOT`, `:`, parentheses) never trigger syntax errors or unintended query grammar.
 */
export function buildFts5MatchQuery(query: string): string | null {
  const rawTokens = tokenizeDocumentSearchText(query);
  if (rawTokens.length === 0) return null;
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const token of rawTokens) {
    if (seen.has(token)) continue;
    seen.add(token);
    unique.push(`"${token.replaceAll('"', '""')}"*`);
    if (unique.length >= MAX_FTS5_QUERY_TOKENS) break;
  }
  return unique.join(" ");
}

/**
 * Returns whether every query token prefix-matches at least one token in `text`.
 * Used to classify whether a hit matched in the Document's title or only in its body.
 */
export function documentTextMatchesAllTokens(
  text: string,
  queryTokens: readonly string[],
): boolean {
  if (queryTokens.length === 0) return false;
  const haystackTokens = tokenizeDocumentSearchText(text);
  if (haystackTokens.length === 0) return false;
  return queryTokens.every((qt) => haystackTokens.some((ht) => ht.startsWith(qt)));
}

/**
 * Returns whether any query token prefix-matches a token in `text`.
 */
export function documentTextMatchesAnyToken(text: string, queryTokens: readonly string[]): boolean {
  if (queryTokens.length === 0) return false;
  const haystackTokens = tokenizeDocumentSearchText(text);
  if (haystackTokens.length === 0) return false;
  return queryTokens.some((qt) => haystackTokens.some((ht) => ht.startsWith(qt)));
}

function foldForOffsetSearch(text: string): string {
  // Preserve 1:1 UTF-16 code-unit alignment with `text` for safe slice offsets.
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] ?? "";
    const stripped = ch
      .toLowerCase()
      .normalize("NFD")
      .replace(LATIN_COMBINING_DIACRITICS, "")
      .normalize("NFC");
    out += stripped.length === 1 ? stripped : ch.toLowerCase().slice(0, 1);
  }
  return out;
}

function findFirstMatchOffset(collapsed: string, query: string): number {
  const foldedText = foldForOffsetSearch(collapsed);
  const foldedQuery = foldForOffsetSearch(query.trim().replaceAll(/\s+/gu, " "));
  if (foldedQuery.length > 0) {
    const exactOffset = foldedText.indexOf(foldedQuery);
    if (exactOffset >= 0) return exactOffset;
  }

  const tokens = tokenizeDocumentSearchText(query).toSorted((a, b) => b.length - a.length);
  for (const token of tokens) {
    const idx = foldedText.indexOf(token);
    if (idx >= 0) return idx;
  }
  return -1;
}

function snapStartForward(text: string, index: number): number {
  if (index <= 0) return 0;
  // Avoid splitting surrogate pairs.
  let pos = index;
  const code = text.charCodeAt(pos);
  if (code >= 0xdc00 && code <= 0xdfff && pos > 0) pos -= 1;
  // If we landed mid-ASCII-word, step forward to the next whitespace within a short bound.
  const prev = text[pos - 1] ?? "";
  const curr = text[pos] ?? "";
  if (/[A-Za-z0-9]/.test(prev) && /[A-Za-z0-9]/.test(curr)) {
    const nextGap = text.indexOf(" ", pos);
    if (nextGap > pos && nextGap - pos <= 16) {
      return nextGap + 1;
    }
  }
  return pos;
}

function snapEndBackward(text: string, index: number): number {
  if (index >= text.length) return text.length;
  let pos = index;
  const code = text.charCodeAt(pos - 1);
  if (code >= 0xd800 && code <= 0xdbff && pos > 1) pos -= 1;
  const curr = text[pos - 1] ?? "";
  const next = text[pos] ?? "";
  if (/[A-Za-z0-9]/.test(curr) && /[A-Za-z0-9]/.test(next)) {
    const prevGap = text.lastIndexOf(" ", pos);
    if (prevGap > 0 && pos - prevGap <= 16) {
      return prevGap;
    }
  }
  return pos;
}

/**
 * Extracts a clean, human-readable snippet excerpt from raw plain text around the best query match.
 * Always slices raw `plainText` (never pre-segmented tokens) so Chinese, Japanese, and English text
 * renders naturally in the Command palette.
 */
export function extractDocumentSearchSnippet(
  plainText: string,
  query: string,
  maxLength = 120,
): string | null {
  const collapsed = plainText.replaceAll(/\s+/gu, " ").trim();
  if (collapsed.length === 0) return null;
  if (collapsed.length <= maxLength) return collapsed;

  const matchOffset = findFirstMatchOffset(collapsed, query);
  const rawStart = matchOffset >= 0 ? Math.max(0, matchOffset - Math.floor(maxLength * 0.3)) : 0;
  const start = snapStartForward(collapsed, rawStart);
  const rawEnd = Math.min(collapsed.length, start + maxLength);
  const end = snapEndBackward(collapsed, rawEnd);
  const slice = collapsed.slice(start, Math.max(start + 1, end)).trim();
  if (slice.length === 0) return null;

  const prefix = start > 0 ? "…" : "";
  const suffix = end < collapsed.length ? "…" : "";
  return `${prefix}${slice}${suffix}`;
}
