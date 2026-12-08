import { diffLines } from "diff";

import { mergeLineRanges, type LineRange } from "./line-model.ts";

// Client-side diff of two reads of an open file (ADR-0038, ADR-0039, SIGO-430):
// uses jsdiff (`diff` 9.0.0) solely to identify 1-based line ranges added or replaced
// in the newer version so the line viewer can tint just-written lines.

function normalizeForLineDiff(text: string): string {
  if (text.length === 0) return "";
  const lf = text.replace(/\r\n/g, "\n");
  return lf.endsWith("\n") ? lf : `${lf}\n`;
}

function countChunkLines(value: string, count: number | undefined): number {
  if (count !== undefined && count >= 0) return count;
  if (value.length === 0) return 0;
  let lines = 0;
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) === 10) lines += 1;
  }
  return value.endsWith("\n") ? lines : lines + 1;
}

/**
 * Compute sorted, disjoint 1-based inclusive line ranges in `nextText` that were added or modified
 * relative to `previousText`. Deletions without replacement produce no ranges in the new file.
 */
export function computeJustWrittenLineRanges(
  previousText: string,
  nextText: string,
): readonly LineRange[] {
  const prevNorm = normalizeForLineDiff(previousText);
  const nextNorm = normalizeForLineDiff(nextText);
  if (prevNorm === nextNorm || nextNorm.length === 0) {
    return [];
  }

  const changes = diffLines(prevNorm, nextNorm);
  const ranges: LineRange[] = [];
  let newLine = 1;

  for (const part of changes) {
    const lineCount = countChunkLines(part.value, part.count);
    if (part.removed) {
      continue;
    }
    if (part.added && lineCount > 0) {
      ranges.push({ start: newLine, end: newLine + lineCount - 1 });
    }
    newLine += lineCount;
  }

  return mergeLineRanges(ranges);
}
