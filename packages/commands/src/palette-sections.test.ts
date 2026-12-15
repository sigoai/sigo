import { describe, expect, it } from "vitest";

import { authorizeOwners } from "./owner.ts";
import type { PaletteItem } from "./palette-item.ts";
import { paletteSections } from "./palette-sections.ts";

const NOW = Date.UTC(2026, 11, 13);
const envA = authorizeOwners({ environmentIds: ["env-a"], workspaceIds: [] });

function terminal(address: string, title: string, environmentId = "env-a"): PaletteItem {
  return {
    ref: { kind: "terminal", environmentId, coreId: "core", address },
    title,
    searchTerms: [],
    primaryCommand: "open-terminal",
    alternateCommand: "open-terminal-right-pane",
    enterable: false,
  };
}

const claude = terminal("t1", "claude — SIGO-13 wrap-up");
const codex = terminal("t2", "codex — review");
const dev = terminal("t3", "pnpm dev");

function titles(groups: ReturnType<typeof paletteSections>) {
  return groups.map(({ label, results }) => [label, results.map(({ item }) => item.title)]);
}

describe("paletteSections", () => {
  it("lists every section's items in their own order with an empty query (DeskPalette inside)", () => {
    const groups = paletteSections(
      [
        { label: "Tab 1 · main", items: [claude, codex], shortcut: ["⌘1"] },
        { label: "Tab 2 · web", items: [dev], shortcut: ["⌘2"] },
      ],
      { query: "", now: NOW, isOwnerAuthorized: envA },
    );
    expect(titles(groups)).toEqual([
      ["Tab 1 · main", ["claude — SIGO-13 wrap-up", "codex — review"]],
      ["Tab 2 · web", ["pnpm dev"]],
    ]);
    expect(groups.map(({ shortcut }) => shortcut)).toEqual([["⌘1"], ["⌘2"]]);
    expect(groups[0]?.results[0]?.kind).toBe("Terminal");
  });

  it("keeps only matching rows under a query, highlights them, and drops sections without a match", () => {
    const groups = paletteSections(
      [
        { label: "Tab 1 · main", items: [claude, codex] },
        { label: "Tab 2 · web", items: [dev] },
      ],
      { query: "rev", now: NOW, isOwnerAuthorized: envA },
    );
    expect(titles(groups)).toEqual([["Tab 1 · main", ["codex — review"]]]);
    expect(groups[0]?.results[0]?.highlight).toEqual([8, 9, 10]);
  });

  it("attributes a duplicated terminal to the tab whose Pane name best matched the query", () => {
    const groups = paletteSections(
      [
        { label: "Tab 1 · main", items: [{ ...claude, subtitleTerms: ["Token auth"] }] },
        { label: "Tab 2 · split", items: [{ ...claude, subtitleTerms: ["Auth review"] }] },
      ],
      { query: "auth", now: NOW, isOwnerAuthorized: envA },
    );
    expect(titles(groups)).toEqual([["Tab 2 · split", ["claude — SIGO-13 wrap-up"]]]);
    expect(groups[0]?.results[0]?.subtitleMatch).toEqual({
      text: "Auth review",
      positions: [0, 1, 2, 3],
    });
  });

  it("keeps exact title ranking and attributes a duplicate to its exact Pane name", () => {
    const named = terminal("t1", "Review");
    const groups = paletteSections(
      [
        { label: "Tab 1", items: [named] },
        { label: "Tab 2", items: [{ ...named, subtitleTerms: ["Review"] }] },
      ],
      { query: "Review", now: NOW, isOwnerAuthorized: envA },
    );
    expect(titles(groups)).toEqual([["Tab 2", ["Review"]]]);
    expect(groups[0]?.results[0]).toMatchObject({
      match: { field: "title", tier: "exact" },
      highlight: [0, 1, 2, 3, 4, 5],
      subtitleMatch: { text: "Review", positions: [0, 1, 2, 3, 4, 5] },
    });
  });

  it("lists a terminal shown in two tabs once, under its first tab, and leaves out unauthorized items", () => {
    const foreign = terminal("t9", "other computer", "env-z");
    const groups = paletteSections(
      [
        { label: "Tab 1 · main", items: [claude, foreign] },
        { label: "Tab 2 · split", items: [claude] },
      ],
      { query: "", now: NOW, isOwnerAuthorized: envA },
    );
    expect(titles(groups)).toEqual([["Tab 1 · main", ["claude — SIGO-13 wrap-up"]]]);
  });
});
