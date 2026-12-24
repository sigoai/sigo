import { describe, expect, test } from "vitest";

import { createCodeViewJsEngine } from "./js-engine.ts";
import {
  buildCodeLineRows,
  buildDiffLineRows,
  changedWords,
  computeLineWindow,
  extractDiffTokenizationInputs,
  extractSelectedLinesText,
  formatDiffCounts,
  formatSelectionReference,
  isLineInRange,
  isLineInRanges,
  mapFileTokensByLineNumber,
  mapTokensToLineNumbers,
  mergeLineRanges,
  normalizeLineSelection,
  resolveWrapMode,
  sliceLineWindow,
  splitCodeLines,
  summarizeDiffHunks,
  type DiffHunk,
  type TokenizedLine,
} from "./line-model.ts";
import {
  createSigoCssVariablesTheme,
  SIGO_SHIKI_THEME_NAME,
  SYNTAX_TOKEN_ROLES,
  syntaxCssVar,
  syntaxTokenRoleFromColor,
} from "./theme.ts";
import { createCodeHighlighter } from "./tokenizer.ts";

describe("syntax CSS-variables theme", () => {
  test("maps every syntax role to its --syntax-* CSS variable and parses it back", () => {
    for (const role of SYNTAX_TOKEN_ROLES) {
      const cssVar = syntaxCssVar(role);
      expect(cssVar).toBe(`var(--syntax-${role})`);
      expect(syntaxTokenRoleFromColor(cssVar)).toBe(role);
    }
    expect(syntaxTokenRoleFromColor(undefined)).toBe("plain");
    expect(syntaxTokenRoleFromColor("#ffffff")).toBe("plain");
    expect(syntaxTokenRoleFromColor("var(--unknown-token)")).toBe("plain");
  });

  test("builds a Shiki CSS-variables theme using only --syntax-* variables and zero hex colors", () => {
    const theme = createSigoCssVariablesTheme();
    expect(theme.name).toBe(SIGO_SHIKI_THEME_NAME);
    expect(theme.fg).toBe("var(--syntax-plain)");

    const serialized = JSON.stringify(theme);
    expect(serialized).not.toMatch(/#[0-9a-f]{3,8}/i);

    const tokenColors = theme.tokenColors ?? [];
    expect(tokenColors.length).toBeGreaterThanOrEqual(8);
    const foregrounds = tokenColors
      .map((rule) => rule.settings.foreground)
      .filter((fg): fg is string => fg !== undefined);
    expect(foregrounds.length).toBeGreaterThanOrEqual(8);
    for (const fg of foregrounds) {
      expect(fg).toMatch(/^var\(--syntax-[a-z]+\)$/);
    }
  });
});

describe("line model: windows, selection, wrapping, diff & just-written ranges", () => {
  test("splits lines normalizing CRLF and ignoring a single trailing newline", () => {
    expect(splitCodeLines("")).toEqual([]);
    expect(splitCodeLines("a\nb\n")).toEqual(["a", "b"]);
    expect(splitCodeLines("a\r\nb\r\nc")).toEqual(["a", "b", "c"]);
    expect(splitCodeLines("a\n\n")).toEqual(["a", ""]);
  });

  test("resolves wrapping rules: Markdown preview wraps, code/diff/source scroll horizontally", () => {
    expect(resolveWrapMode("markdown-preview")).toBe("wrap");
    expect(resolveWrapMode("code")).toBe("nowrap");
    expect(resolveWrapMode("diff")).toBe("nowrap");
    expect(resolveWrapMode("markdown-source")).toBe("nowrap");
  });

  test("computes bounded line windows with overscan and slices rows cleanly", () => {
    expect(computeLineWindow(0, 0, 20, 5)).toEqual({
      startIndex: 0,
      endIndex: 0,
      totalLines: 0,
    });

    const win = computeLineWindow(2000, 100, 40, 12);
    expect(win).toEqual({ startIndex: 88, endIndex: 152, totalLines: 2000 });

    const topWin = computeLineWindow(50, 2, 15, 10);
    expect(topWin).toEqual({ startIndex: 0, endIndex: 27, totalLines: 50 });

    const bottomWin = computeLineWindow(50, 42, 15, 10);
    expect(bottomWin).toEqual({ startIndex: 32, endIndex: 50, totalLines: 50 });

    const items = Array.from({ length: 50 }, (_, i) => i + 1);
    expect(sliceLineWindow(items, bottomWin)).toEqual(items.slice(32, 50));
  });

  test("normalizes selection ranges, formats path:from-to references, and extracts text", () => {
    expect(normalizeLineSelection(23, 18, 40)).toEqual({ start: 18, end: 23 });
    expect(normalizeLineSelection(-5, 100, 40)).toEqual({ start: 1, end: 40 });
    expect(normalizeLineSelection(7, 7)).toEqual({ start: 7, end: 7 });

    expect(isLineInRange(18, { start: 18, end: 23 })).toBe(true);
    expect(isLineInRange(23, { start: 18, end: 23 })).toBe(true);
    expect(isLineInRange(17, { start: 18, end: 23 })).toBe(false);
    expect(isLineInRange(18, null)).toBe(false);

    expect(formatSelectionReference("apps/web/src/layout.tsx", { start: 18, end: 23 })).toBe(
      "apps/web/src/layout.tsx:18-23",
    );
    expect(formatSelectionReference("README.md", { start: 4, end: 4 })).toBe("README.md:4");

    expect(
      extractSelectedLinesText(["line 1", "line 2", "line 3", "line 4"], { start: 2, end: 3 }),
    ).toBe("line 2\nline 3");
  });

  test("merges overlapping and adjacent just-written line ranges", () => {
    const merged = mergeLineRanges([
      { start: 25, end: 27 },
      { start: 10, end: 12 },
      { start: 13, end: 15 },
      { start: 11, end: 14 },
    ]);
    expect(merged).toEqual([
      { start: 10, end: 15 },
      { start: 25, end: 27 },
    ]);
    expect(isLineInRanges(12, merged)).toBe(true);
    expect(isLineInRanges(20, merged)).toBe(false);
    expect(isLineInRanges(26, merged)).toBe(true);
  });

  test("builds code line rows with syntax tokens, selection, just-written, and target marks", () => {
    const tokensByLine: readonly TokenizedLine[] = [
      [
        { text: "const", role: "keyword" },
        { text: " x = ", role: "plain" },
        { text: "1", role: "number" },
      ],
      [{ text: "// note", role: "comment", italic: true }],
      [{ text: "export { x };", role: "plain" }],
    ];

    const rows = buildCodeLineRows({
      lines: ["const x = 1", "// note", "export { x };"],
      tokensByLine,
      selectedRange: { start: 1, end: 2 },
      justWrittenRanges: [{ start: 2, end: 3 }],
      targetLine: 3,
    });

    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      index: 0,
      lineNumber: 1,
      sign: "",
      kind: "code",
      selected: true,
      justWritten: false,
      target: false,
      tokens: tokensByLine[0],
    });
    expect(rows[1]).toMatchObject({
      index: 1,
      lineNumber: 2,
      selected: true,
      justWritten: true,
      target: false,
    });
    expect(rows[2]).toMatchObject({
      index: 2,
      lineNumber: 3,
      selected: false,
      justWritten: true,
      target: true,
    });
  });

  test("falls back to plain single-token rows when syntax tokens are absent", () => {
    const rows = buildCodeLineRows({ lines: ["hello", ""] });
    expect(rows[0]?.tokens).toEqual([{ text: "hello", role: "plain" }]);
    expect(rows[1]?.tokens).toEqual([{ text: "", role: "plain" }]);
  });

  test("builds diff line rows from structured server hunks with optional token maps", () => {
    const hunks: readonly DiffHunk[] = [
      {
        header: "@@ -1,3 +1,3 @@",
        oldStart: 1,
        oldLines: 3,
        newStart: 1,
        newLines: 3,
        lines: [
          { kind: "context", oldLine: 1, newLine: 1, text: "const a = 1;" },
          { kind: "remove", oldLine: 2, newLine: null, text: "const b = 2;" },
          { kind: "add", oldLine: null, newLine: 2, text: "const b = 3;" },
        ],
      },
    ];

    const newTokens = new Map<number, TokenizedLine>([
      [
        2,
        [
          { text: "const", role: "keyword" },
          { text: " b = ", role: "plain" },
          { text: "3", role: "number" },
          { text: ";", role: "operator" },
        ],
      ],
    ]);

    const rows = buildDiffLineRows({
      hunks,
      newTokensByLineNumber: newTokens,
      selectedRange: { start: 2, end: 2 },
    });

    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      kind: "context",
      lineNumber: 1,
      oldLineNumber: 1,
      sign: "",
    });
    expect(rows[1]).toMatchObject({
      kind: "remove",
      lineNumber: null,
      oldLineNumber: 2,
      sign: "-",
      selected: false,
    });
    expect(rows[2]).toMatchObject({
      kind: "add",
      lineNumber: 2,
      oldLineNumber: null,
      sign: "+",
      selected: true,
      tokens: newTokens.get(2),
    });
  });

  test("says how many lines a patch leaves out, also before its first change", () => {
    const line = (at: number) => ({
      kind: "context" as const,
      oldLine: at,
      newLine: at,
      text: "same",
    });
    const added = { kind: "add" as const, oldLine: null, newLine: 31, text: "new" };
    const rows = buildDiffLineRows({
      hunks: [
        { header: "", oldStart: 2, oldLines: 1, newStart: 2, newLines: 1, lines: [line(2)] },
        {
          header: "",
          oldStart: 30,
          oldLines: 1,
          newStart: 30,
          newLines: 2,
          lines: [line(30), added],
        },
      ],
    });
    expect(rows.map(({ kind, text }) => [kind, text])).toEqual([
      ["hunk", "1 unchanged line"],
      ["context", "same"],
      ["hunk", "27 unchanged lines"],
      ["context", "same"],
      ["add", "new"],
    ]);
  });

  test("marks the words that differ, and none between unlike lines", () => {
    expect(changedWords("follow the tree.", "follow the tree; never.")).toEqual({
      before: [15, 15],
      after: [15, 22],
    });
    expect(changedWords("const gap = 6;", "const gap = 12;")).toEqual({
      before: [12, 13],
      after: [12, 14],
    });
    expect(changedWords("return null;", "throw new Error();")).toBeUndefined();
    expect(changedWords("", "added")).toBeUndefined();
  });

  test("highlights both added/context and removed lines across multiple hunks via Shiki tokenizer", async () => {
    const hunks: readonly DiffHunk[] = [
      {
        header: "@@ -1,3 +1,3 @@",
        oldStart: 1,
        oldLines: 3,
        newStart: 1,
        newLines: 3,
        lines: [
          { kind: "context", oldLine: 1, newLine: 1, text: "const base = 1;" },
          { kind: "remove", oldLine: 2, newLine: null, text: "const oldLabel = 'before';" },
          { kind: "add", oldLine: null, newLine: 2, text: "const newLabel = 'after';" },
          { kind: "context", oldLine: 3, newLine: 3, text: "export { base };" },
        ],
      },
      {
        header: "@@ -10,1 +10,2 @@ export function helper",
        oldStart: 10,
        oldLines: 1,
        newStart: 10,
        newLines: 2,
        lines: [
          { kind: "context", oldLine: 10, newLine: 10, text: "return base;" },
          { kind: "add", oldLine: null, newLine: 11, text: "// added note" },
        ],
      },
    ];

    const inputs = extractDiffTokenizationInputs(hunks);
    expect(inputs.newLineNumbers).toEqual([1, 2, 3, 10, 11]);
    expect(inputs.oldLineNumbers).toEqual([1, 2, 3, 10]);

    const highlighter = createCodeHighlighter({ engine: createCodeViewJsEngine });
    try {
      const [newTok, oldTok] = await Promise.all([
        highlighter.tokenize(inputs.newCode, "src/example.ts"),
        highlighter.tokenize(inputs.oldCode, "src/example.ts"),
      ]);
      expect(newTok.degraded).toBe(false);
      expect(oldTok.degraded).toBe(false);

      const newMap = mapTokensToLineNumbers(inputs.newLineNumbers, newTok.lines);
      const oldMap = mapTokensToLineNumbers(inputs.oldLineNumbers, oldTok.lines);
      const rows = buildDiffLineRows({
        hunks,
        newTokensByLineNumber: newMap,
        oldTokensByLineNumber: oldMap,
        justWrittenRanges: [{ start: 2, end: 2 }],
        targetLine: 11,
      });

      expect(rows).toHaveLength(7);
      // Removed line keeps oldLineNumber, has sign "-", null new lineNumber, never selected/justWritten, and gets syntax tokens.
      expect(rows[1]).toMatchObject({
        kind: "remove",
        lineNumber: null,
        oldLineNumber: 2,
        sign: "-",
        selected: false,
        justWritten: false,
      });
      expect(rows[1]?.tokens.some((tok) => tok.role === "keyword")).toBe(true);
      expect(rows[1]?.tokens.some((tok) => tok.role === "string")).toBe(true);

      // Added line gets sign "+", new lineNumber 2, justWritten=true, and syntax tokens.
      expect(rows[2]).toMatchObject({
        kind: "add",
        lineNumber: 2,
        oldLineNumber: null,
        sign: "+",
        justWritten: true,
      });
      expect(rows[2]?.tokens.some((tok) => tok.role === "keyword")).toBe(true);
      expect(rows[2]?.tokens.some((tok) => tok.role === "string")).toBe(true);

      // Second hunk added comment line gets target=true and comment token.
      expect(rows[6]).toMatchObject({
        kind: "add",
        lineNumber: 11,
        sign: "+",
        target: true,
      });
      expect(rows[6]?.tokens.some((tok) => tok.role === "comment")).toBe(true);
    } finally {
      highlighter.dispose();
    }
  });

  test("handles empty hunks, full-file token mapping, hunk summarization, and +N −M formatting", () => {
    expect(buildDiffLineRows({ hunks: [] })).toEqual([]);
    expect(summarizeDiffHunks([])).toEqual({ added: 0, removed: 0 });

    const deletedHunk: readonly DiffHunk[] = [
      {
        header: "@@ -1,2 +0,0 @@",
        oldStart: 1,
        oldLines: 2,
        newStart: 0,
        newLines: 0,
        lines: [
          { kind: "remove", oldLine: 1, newLine: null, text: "a" },
          { kind: "remove", oldLine: 2, newLine: null, text: "b" },
        ],
      },
    ];
    expect(summarizeDiffHunks(deletedHunk)).toEqual({ added: 0, removed: 2 });
    const deletedRows = buildDiffLineRows({ hunks: deletedHunk });
    expect(
      deletedRows.map((row) => [row.kind, row.sign, row.lineNumber, row.oldLineNumber]),
    ).toEqual([
      ["remove", "-", null, 1],
      ["remove", "-", null, 2],
    ]);

    const fileMap = mapFileTokensByLineNumber([
      [{ text: "a", role: "plain" }],
      [{ text: "b", role: "keyword" }],
    ]);
    expect(fileMap.get(1)).toEqual([{ text: "a", role: "plain" }]);
    expect(fileMap.get(2)).toEqual([{ text: "b", role: "keyword" }]);

    expect(formatDiffCounts(18, 4)).toEqual({
      added: "+18",
      removed: "−4",
      ariaLabel: "18 lines added, 4 removed",
    });
    expect(formatDiffCounts(1, 0)).toEqual({
      added: "+1",
      removed: "−0",
      ariaLabel: "1 line added, 0 removed",
    });
  });
});
