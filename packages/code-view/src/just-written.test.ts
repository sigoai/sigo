import { describe, expect, test } from "vitest";

import { buildCodeLineRows, computeJustWrittenLineRanges, splitCodeLines } from "./index.ts";

describe("computeJustWrittenLineRanges", () => {
  test("returns empty ranges for identical text or deletion-only edits", () => {
    expect(computeJustWrittenLineRanges("a\nb\nc\n", "a\nb\nc\n")).toEqual([]);
    expect(computeJustWrittenLineRanges("", "")).toEqual([]);
    expect(computeJustWrittenLineRanges("a\nb\nc\n", "a\nc\n")).toEqual([]);
    expect(computeJustWrittenLineRanges("a\nb\n", "")).toEqual([]);
  });

  test("returns all lines when writing into a previously empty file", () => {
    expect(computeJustWrittenLineRanges("", "first\nsecond\nthird\n")).toEqual([
      { start: 1, end: 3 },
    ]);
    expect(computeJustWrittenLineRanges("", "single line")).toEqual([{ start: 1, end: 1 }]);
  });

  test("computes exact 1-based ranges for insertions and replacements across multiple hunks", () => {
    const previous = [
      "import { a } from './a';",
      "const x = 1;",
      "const y = 2;",
      "export function run() {",
      "  return x + y;",
      "}",
      "",
    ].join("\n");
    const next = [
      "import { a } from './a';",
      "const x = 10;",
      "const y = 2;",
      "export function run() {",
      "  const sum = x + y;",
      "  console.log(sum);",
      "  return sum;",
      "}",
      "",
    ].join("\n");

    const ranges = computeJustWrittenLineRanges(previous, next);
    expect(ranges).toEqual([
      { start: 2, end: 2 },
      { start: 5, end: 7 },
    ]);

    const rows = buildCodeLineRows({
      lines: splitCodeLines(next),
      justWrittenRanges: ranges,
    });
    expect(rows.filter((row) => row.justWritten).map((row) => row.lineNumber)).toEqual([
      2, 5, 6, 7,
    ]);
  });

  test("does not falsely highlight the previous final line when appending after a file without a trailing newline", () => {
    const previous = "line 1\nline 2";
    const next = "line 1\nline 2\nline 3\nline 4";
    expect(computeJustWrittenLineRanges(previous, next)).toEqual([{ start: 3, end: 4 }]);
  });

  test("normalizes CRLF line endings without false positives on unchanged lines", () => {
    const previous = "alpha\r\nbeta\r\ngamma\r\n";
    const next = "alpha\nbeta updated\ngamma\n";
    expect(computeJustWrittenLineRanges(previous, next)).toEqual([{ start: 2, end: 2 }]);
    expect(computeJustWrittenLineRanges("a\r\nb\r\n", "a\nb\n")).toEqual([]);
  });

  test("handles CJK lines and preserves exact 1-based line numbers", () => {
    const previous = "第一行\n第二行\n第三行\n";
    const next = "第一行\n第二行（已更新）\n新增一行\n第三行\n";
    expect(computeJustWrittenLineRanges(previous, next)).toEqual([{ start: 2, end: 3 }]);
  });
});
