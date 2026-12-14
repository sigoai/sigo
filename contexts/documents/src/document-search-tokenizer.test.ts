import { describe, expect, it } from "vitest";

import {
  DOCUMENTS_SEARCH_PATH,
  DOCUMENT_SEARCH_PREFERRED_LIMIT,
  buildFts5MatchQuery,
  extractDocumentSearchSnippet,
  isDocumentSearchQuery,
  parseDocumentSearchRequest,
  segmentDocumentSearchText,
  tokenizeDocumentSearchText,
} from "./contract.ts";

describe("shared Intl.Segmenter document search tokenizer", () => {
  it("segments Chinese words and preserves word tokens for FTS5 and MiniSearch", () => {
    const tokens = tokenizeDocumentSearchText("全栈架构文档搜索支持中文词语检索");
    expect(tokens).toEqual(
      expect.arrayContaining(["架构", "搜索", "支持", "中文", "词语", "检索"]),
    );
    expect(segmentDocumentSearchText("中文词语检索")).toBe(
      tokenizeDocumentSearchText("中文词语检索").join(" "),
    );
  });

  it("segments Japanese kanji, hiragana, and katakana while preserving dakuten", () => {
    const tokens = tokenizeDocumentSearchText("日本語テキストの全文検索エンジンとデータベース同期");
    expect(tokens).toEqual(
      expect.arrayContaining([
        "日本語",
        "テキスト",
        "全文",
        "検索",
        "エンジン",
        "データベース",
        "同期",
      ]),
    );
    expect(tokens).not.toContain("テータベース");
  });

  it("normalizes mixed CJK, Latin, diacritics, and punctuation consistently", () => {
    const tokens = tokenizeDocumentSearchText(
      "Café TypeScript_compiler hello.world SIGO-797 中文词语 日本語",
    );
    expect(tokens).toEqual([
      "cafe",
      "typescript",
      "compiler",
      "hello",
      "world",
      "sigo",
      "797",
      "中文",
      "词语",
      "日本語",
    ]);
  });

  it("builds safe FTS5 prefix match queries that neutralize FTS5 operators", () => {
    expect(buildFts5MatchQuery("types")).toBe('"types"*');
    expect(buildFts5MatchQuery("中文 词语")).toBe('"中文"* "词语"*');
    expect(buildFts5MatchQuery("AND NOT OR (foo:bar)")).toBe('"and"* "not"* "or"* "foo"* "bar"*');
    expect(buildFts5MatchQuery("   ---   ")).toBeNull();
  });

  it("extracts human-readable snippets from raw body text rather than segmented tokens", () => {
    const longPrefix = "Introductory architecture context for workspace synchronization. ".repeat(
      3,
    );
    const body = `${longPrefix}\n我们采用全栈架构设计来实现中文词语检索和离线同步。\nMore trailing details about 日本語テキスト and TypeScript prefix matching.`;

    const zhSnippet = extractDocumentSearchSnippet(body, "中文词语", 80);
    expect(zhSnippet).not.toBeNull();
    expect(zhSnippet).toContain("中文词语检索");
    expect(zhSnippet).not.toContain("中文 词语");
    expect(zhSnippet?.startsWith("…")).toBe(true);

    const jaSnippet = extractDocumentSearchSnippet(body, "日本語", 80);
    expect(jaSnippet).not.toBeNull();
    expect(jaSnippet).toContain("日本語テキスト");

    const enSnippet = extractDocumentSearchSnippet(body, "types", 80);
    expect(enSnippet).not.toBeNull();
    expect(enSnippet).toContain("TypeScript");

    expect(extractDocumentSearchSnippet("   \n\t  ", "types")).toBeNull();
  });

  it("validates Document search query strings and request parameters", () => {
    expect(DOCUMENTS_SEARCH_PATH).toBe("/v1/workspaces/documents/search");
    expect(isDocumentSearchQuery("")).toBe(false);
    expect(isDocumentSearchQuery("c")).toBe(false);
    expect(isDocumentSearchQuery("ty")).toBe(true);
    expect(isDocumentSearchQuery("中文")).toBe(true);
    expect(isDocumentSearchQuery("桜")).toBe(true);
    expect(isDocumentSearchQuery("---")).toBe(false);

    expect(parseDocumentSearchRequest(new URLSearchParams("q=c"))).toBeUndefined();
    expect(parseDocumentSearchRequest(new URLSearchParams("q=中文&prefer=ws-1,ws-2"))).toEqual({
      query: "中文",
      preferredWorkspaceIds: ["ws-1", "ws-2"],
    });
    const tooMany = Array.from(
      { length: DOCUMENT_SEARCH_PREFERRED_LIMIT + 1 },
      (_, i) => `ws-${i}`,
    );
    expect(
      parseDocumentSearchRequest(new URLSearchParams(`q=test&prefer=${tooMany.join(",")}`)),
    ).toBeUndefined();
  });
});
