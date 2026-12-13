import {
  FILES_SEARCH_MAX_SPANS_PER_ENTRY,
  type FilesSearchEntry,
  type FilesSearchMatchSpan,
} from "../contract.ts";
import type { IndexedPathEntry } from "./files-path-index-build.ts";

// Query parsing and path matching for Files search (ADR-0038, SIGO-425).

interface ParsedQuery {
  readonly rawLower: string;
  readonly tokens: readonly string[];
}

interface MatchedCandidate {
  readonly tier: 0 | 1 | 2;
  readonly entry: FilesSearchEntry;
}

export function parseSearchQuery(query: string): ParsedQuery | null {
  const trimmed = query.trim();
  if (trimmed.length === 0) return null;
  const rawLower = trimmed.toLowerCase();
  const tokens = rawLower.split(/\s+/).filter((token) => token.length > 0);
  if (tokens.length === 0) return null;
  return { rawLower, tokens };
}

function mergeSpans(rawSpans: FilesSearchMatchSpan[]): readonly FilesSearchMatchSpan[] {
  if (rawSpans.length <= 1) return rawSpans;
  rawSpans.sort((left, right) => (left[0] !== right[0] ? left[0] - right[0] : left[1] - right[1]));
  const merged: FilesSearchMatchSpan[] = [];
  for (const span of rawSpans) {
    const prev = merged[merged.length - 1];
    if (!prev || span[0] > prev[1]) {
      merged.push(span);
    } else if (span[1] > prev[1]) {
      merged[merged.length - 1] = [prev[0], span[1]];
    }
  }
  return merged.length > FILES_SEARCH_MAX_SPANS_PER_ENTRY
    ? merged.slice(0, FILES_SEARCH_MAX_SPANS_PER_ENTRY)
    : merged;
}

function collectTokenSpans(lowerPath: string, token: string, out: FilesSearchMatchSpan[]): number {
  let first = -1;
  let from = 0;
  while (out.length < FILES_SEARCH_MAX_SPANS_PER_ENTRY) {
    const idx = lowerPath.indexOf(token, from);
    if (idx < 0) break;
    if (first < 0) first = idx;
    out.push([idx, idx + token.length]);
    from = idx + token.length;
  }
  return first;
}

/**
 * Match a single indexed path against a parsed query.
 * Prefers exact substring matches (including spaces); falls back to multi-token substring matching.
 */
export function matchIndexedPath(
  entry: IndexedPathEntry,
  query: ParsedQuery,
): MatchedCandidate | null {
  const { lowerPath, baseStart } = entry;
  const exactIndex = lowerPath.indexOf(query.rawLower);
  if (exactIndex >= 0) {
    const spans: FilesSearchMatchSpan[] = [];
    collectTokenSpans(lowerPath, query.rawLower, spans);
    const baseMatchIndex = lowerPath.indexOf(query.rawLower, baseStart);
    const tier: 0 | 1 | 2 = baseMatchIndex === baseStart ? 0 : baseMatchIndex > baseStart ? 1 : 2;
    return {
      tier,
      entry: {
        path: entry.path,
        kind: entry.kind,
        matches: mergeSpans(spans),
      },
    };
  }

  if (query.tokens.length <= 1) {
    return null;
  }

  const spans: FilesSearchMatchSpan[] = [];
  let allInBase = true;
  for (const token of query.tokens) {
    const first = collectTokenSpans(lowerPath, token, spans);
    if (first < 0) return null;
    if (lowerPath.indexOf(token, baseStart) < 0) {
      allInBase = false;
    }
  }

  return {
    tier: allInBase ? 1 : 2,
    entry: {
      path: entry.path,
      kind: entry.kind,
      matches: mergeSpans(spans),
    },
  };
}

export function estimateEntryBytes(entry: FilesSearchEntry): number {
  const spansBytes = entry.matches ? entry.matches.length * 14 : 0;
  return entry.path.length * 2 + 48 + spansBytes;
}
