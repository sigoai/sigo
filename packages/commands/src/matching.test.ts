import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  compareMatchTiers,
  matchItem,
  matchText,
  normalizeQuery,
  prepareQuery,
} from "./matching.ts";

describe("normalizeQuery", () => {
  it("trims, lowercases, collapses whitespace, and folds full-width characters", () => {
    expect(normalizeQuery("  Sigo   WEB ")).toBe("sigo web");
    expect(normalizeQuery("ＡＢＣ")).toBe("abc");
  });

  it("keeps the keys that Palette memory has stored", () => {
    // Folding for a search goes further: it joins the letter and its mark, and has one sigma.
    for (const key of [
      "sigo web",
      "j\u030cani",
      "\u03bf\u03b4\u03bf\u03c2",
      "caf\u00e9 \u56fe\u7247",
    ]) {
      expect(normalizeQuery(` ${key.toUpperCase()}\u3000`)).toBe(key);
    }
  });

  it("separates words where the words of a search are separated", () => {
    const query = prepareQuery("a\ufeffb\u0085c \u2028d");
    expect(query.normalized).toBe("a\ufeffb c d");
    expect(query.words).toEqual(["a\ufeffb", "c", "d"]);
    expect(query.folded).toBe("a\ufeffb c d");
  });
});

// The native palette of the Desktop app passes the same cases.
const { cases: titleCases } = JSON.parse(
  readFileSync(new URL("../fixtures/match-titles.json", import.meta.url), "utf8"),
) as { cases: { name: string; query: string; title: string; marked: string | null }[] };

describe("matchText", () => {
  it.each(titleCases)("passes the shared case: $name", ({ query, title, marked }) => {
    const positions = matchText(query, title)?.positions;
    const shown =
      positions &&
      title
        .split("")
        .map((unit, at) => (positions.includes(at) ? `[${unit}]` : unit))
        .join("");
    expect(shown?.replaceAll("][", "") ?? null).toBe(marked);
  });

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

  it("splits a CJK query into words that may stand in any order", () => {
    expect(matchText("部署 sigo", "Sigo 前端部署")).toMatchObject({
      tier: "fuzzy",
      positions: [0, 1, 2, 3, 7, 8],
    });
    expect(matchText("部署\u3000ＳＩＧＯ", "sigo 部署")).toMatchObject({ tier: "word-initial" });
    expect(matchText("部署 relay", "Sigo 前端部署")).toBeNull();
    // Letters beside CJK text are a word of their own, not scattered letters.
    expect(matchText("部署 sg", "Sigo 前端部署")).toBeNull();
  });

  it("marks a word once, where a word starts when it can", () => {
    expect(matchText("端 web", "cobweb web 端")?.positions).toEqual([7, 8, 9, 11]);
  });

  it("marks CJK words in the text as it is shown", () => {
    // The ellipsis becomes three dots and the accent joins its letter in the folded form.
    expect(matchText("图片", "e\u0301\u2026 图片")?.positions).toEqual([4, 5]);
  });

  it("treats an empty query as a prefix of every text", () => {
    expect(matchText("", "sigo-web")).toEqual({ tier: "prefix", score: 0, positions: [] });
  });
});

describe("compareMatchTiers", () => {
  it("orders exact, prefix, word-initial, fuzzy, label", () => {
    const tiers = (["label", "fuzzy", "exact", "word-initial", "prefix"] as const).toSorted(
      compareMatchTiers,
    );
    expect(tiers).toEqual(["exact", "prefix", "word-initial", "fuzzy", "label"]);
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

describe("matchItem by words", () => {
  const item = {
    title: "PAY-39 Telegram 机器人发送图片失败",
    wordMatch: { labels: [{ name: "Checkout" }, { name: "Bug" }, { name: "Checkout v2" }] },
  };

  it("finds every word in any order, and never scattered letters", () => {
    expect(matchItem("图片 telegram", item)).toMatchObject({ tier: "fuzzy", field: "title" });
    expect(matchItem("telegram 视频", item)).toBeNull();
    expect(matchItem("tgrm", item)).toBeNull();
    expect(matchItem("pay-39", item)).toMatchObject({ tier: "prefix" });
  });

  it("names the labels only when the title is not enough, below every match of a title", () => {
    expect(matchItem("telegram", item)?.labels).toBeUndefined();
    expect(matchItem("39 check", item)).toMatchObject({
      tier: "label",
      field: "title",
      positions: [4, 5],
      labels: [{ index: 0, positions: [0, 1, 2, 3, 4] }],
    });
    expect(matchItem("bug v2", item)?.labels).toEqual([
      { index: 1, positions: [0, 1, 2] },
      { index: 2, positions: [9, 10] },
    ]);
    expect(matchItem("checkout relay", item)).toBeNull();
  });

  it("needs the same labels when only those it needed are left", () => {
    const named = (...names: string[]) => ({
      title: "Refund flow",
      wordMatch: { labels: names.map((name) => ({ name })) },
    });
    const all = ["Bug", "Checklist", "Checkout"];
    const first = matchItem("checkout check", named(...all))?.labels ?? [];
    const names = first.map(({ index }) => all[index] ?? "");
    expect(names).toEqual(["Checklist", "Checkout"]);
    expect(matchItem("checkout check", named(...names))?.labels).toHaveLength(2);
  });
});
