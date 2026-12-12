import { describe, expect, it } from "vitest";

import { compareMatchTiers, matchItem, matchText, normalizeQuery } from "./matching.ts";

describe("normalizeQuery", () => {
  it("trims, lowercases, collapses whitespace, and folds full-width characters", () => {
    expect(normalizeQuery("  Sigo   WEB ")).toBe("sigo web");
    expect(normalizeQuery("ＡＢＣ")).toBe("abc");
  });
});

describe("matchText", () => {
  it("classifies an equal text as exact with every position hit", () => {
    expect(matchText("Sigo-Web", "sigo-web")).toMatchObject({
      tier: "exact",
      positions: [0, 1, 2, 3, 4, 5, 6, 7],
    });
  });

  it("classifies a leading substring as prefix", () => {
    expect(matchText("sig", "sigo-web")).toMatchObject({ tier: "prefix", positions: [0, 1, 2] });
  });

  it("matches word initials such as sw for sigo-web", () => {
    expect(matchText("sw", "sigo-web")).toMatchObject({ tier: "word-initial", positions: [0, 5] });
  });

  it("matches runs that start at word boundaries, including path separators and camelCase", () => {
    expect(matchText("web", "sigo-web")).toMatchObject({
      tier: "word-initial",
      positions: [5, 6, 7],
    });
    expect(matchText("srcm", "apps/src/main.ts")).toMatchObject({
      tier: "word-initial",
      positions: [5, 6, 7, 9],
    });
    expect(matchText("cp", "commandPalette")).toMatchObject({
      tier: "word-initial",
      positions: [0, 7],
    });
  });

  it("backtracks to find word-initial runs a greedy scan would miss", () => {
    expect(matchText("wea", "web-east")).toMatchObject({
      tier: "word-initial",
      positions: [0, 4, 5],
    });
  });

  it("treats query whitespace as a word separator", () => {
    expect(matchText("sigo web", "sigo-web")).toMatchObject({
      tier: "word-initial",
      positions: [0, 1, 2, 3, 5, 6, 7],
    });
  });

  it("falls back to fuzzy subsequence matching and reports hit positions", () => {
    expect(matchText("sgwb", "sigo-web")).toMatchObject({
      tier: "fuzzy",
      positions: [0, 2, 5, 7],
    });
  });

  it("prefers consecutive hits and boundary hits when aligning a fuzzy match", () => {
    // "ab" can align to positions [1, 4] or [3, 4]; the consecutive alignment wins.
    expect(matchText("ab", "xaxab")?.positions).toEqual([3, 4]);
    // A word-boundary hit outweighs a short consecutive run elsewhere.
    expect(matchText("ab", "axxab")?.positions).toEqual([0, 4]);
  });

  it("scores tighter fuzzy matches higher than scattered ones", () => {
    const tight = matchText("ter", "xterminal");
    const loose = matchText("ter", "xtxexr");
    expect(tight?.tier).toBe("fuzzy");
    expect(loose?.tier).toBe("fuzzy");
    expect(tight!.score).toBeGreaterThan(loose!.score);
  });

  it("returns null when the query is not a subsequence", () => {
    expect(matchText("xyz", "sigo-web")).toBeNull();
  });

  it("matches CJK queries by substring only", () => {
    expect(matchText("部署", "修复部署脚本")).toMatchObject({ tier: "fuzzy", positions: [2, 3] });
    expect(matchText("修复", "修复部署脚本")).toMatchObject({ tier: "prefix", positions: [0, 1] });
    expect(matchText("修本", "修复部署脚本")).toBeNull();
  });

  it("treats an empty query as a prefix of every text", () => {
    expect(matchText("", "sigo-web")).toEqual({ tier: "prefix", score: 0, positions: [] });
  });
});

describe("compareMatchTiers", () => {
  it("orders exact, prefix, word-initial, fuzzy", () => {
    const tiers = (["fuzzy", "exact", "word-initial", "prefix"] as const).toSorted(
      compareMatchTiers,
    );
    expect(tiers).toEqual(["exact", "prefix", "word-initial", "fuzzy"]);
  });
});

describe("matchItem", () => {
  it("uses the best of the title and search terms and reports which field matched", () => {
    const item = { title: "Fix deploy script", searchTerms: ["PAY-12"] };
    expect(matchItem("pay-12", item)).toMatchObject({ tier: "exact", field: { term: 0 } });
    expect(matchItem("fix", item)).toMatchObject({
      tier: "prefix",
      field: "title",
      positions: [0, 1, 2],
    });
    expect(matchItem("zzz", item)).toBeNull();
  });

  it("prefers the title when a term matches in the same tier", () => {
    const item = { title: "web", searchTerms: ["web"] };
    expect(matchItem("web", item)?.field).toBe("title");
  });
});
