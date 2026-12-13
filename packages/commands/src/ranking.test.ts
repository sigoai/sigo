import { describe, expect, it } from "vitest";

import { ownerKey } from "./owner.ts";
import { emptyPaletteMemory, recordChoice, recordVisit } from "./palette-memory.ts";
import { rankItems, type RankableItem } from "./ranking.ts";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 10);
const envA = ownerKey({ kind: "environment", environmentId: "env-a" });
const envB = ownerKey({ kind: "environment", environmentId: "env-b" });
const everyone = () => true;

function item(id: string, title: string, extra: Partial<RankableItem> = {}): RankableItem {
  return { id, title, owner: envA, ...extra };
}

const ids = (ranked: readonly { readonly item: RankableItem }[]) =>
  ranked.map((entry) => entry.item.id);

describe("rankItems", () => {
  it("drops items that do not match and orders exact, prefix, word-initial, fuzzy", () => {
    const items = [
      item("fuzzy", "sxw"),
      item("initial", "sigo-web"),
      item("nomatch", "deploy"),
      item("prefix", "sweep"),
      item("exact", "sw"),
    ];
    const ranked = rankItems(items, {
      query: "sw",
      scope: "root",
      now: NOW,
      isOwnerAuthorized: everyone,
    });
    expect(ids(ranked)).toEqual(["exact", "prefix", "initial", "fuzzy"]);
    expect(ranked[2]?.match).toMatchObject({
      tier: "word-initial",
      field: "title",
      positions: [0, 5],
    });
  });

  it("ranks exact and prefix matches above fuzzy matches even with heavy memory", () => {
    let memory = emptyPaletteMemory("acct");
    for (let index = 0; index < 20; index += 1) {
      memory = recordVisit(memory, { itemId: "fuzzy", owner: envA }, NOW);
    }
    const items = [item("fuzzy", "wxaxb"), item("prefix", "wab-thing"), item("exact", "wab")];
    const ranked = rankItems(items, {
      query: "wab",
      scope: "root",
      now: NOW,
      isOwnerAuthorized: everyone,
      memory,
    });
    expect(ids(ranked)).toEqual(["exact", "prefix", "fuzzy"]);
  });

  it("prefers the item chosen for the same query and Scope within its tier, without crossing tiers", () => {
    let memory = emptyPaletteMemory("acct");
    memory = recordChoice(
      memory,
      { query: "web", scope: "root", itemId: "web-b", owner: envA },
      NOW,
    );
    memory = recordChoice(
      memory,
      { query: "web", scope: "spaces", itemId: "web-a", owner: envA },
      NOW,
    );
    memory = recordChoice(
      memory,
      { query: "app", scope: "root", itemId: "x-app", owner: envA },
      NOW,
    );
    const items = [item("web-a", "web-alpha"), item("web-b", "web-beta"), item("exact", "web")];

    const root = rankItems(items, {
      query: "Web",
      scope: "root",
      now: NOW,
      isOwnerAuthorized: everyone,
      memory,
    });
    expect(ids(root)).toEqual(["exact", "web-b", "web-a"]);
    expect(root[1]?.chosen).toBe(true);

    const spaces = rankItems(items, {
      query: "web",
      scope: "spaces",
      now: NOW,
      isOwnerAuthorized: everyone,
      memory,
    });
    expect(ids(spaces)).toEqual(["exact", "web-a", "web-b"]);
  });

  it("orders the rest of a tier by decayed visit score", () => {
    let memory = emptyPaletteMemory("acct");
    memory = recordVisit(memory, { itemId: "old", owner: envA }, NOW - 9 * DAY);
    memory = recordVisit(memory, { itemId: "old", owner: envA }, NOW - 9 * DAY);
    memory = recordVisit(memory, { itemId: "fresh", owner: envA }, NOW - DAY);
    const items = [item("never", "web-c"), item("old", "web-a"), item("fresh", "web-b")];
    const ranked = rankItems(items, {
      query: "web",
      scope: "root",
      now: NOW,
      isOwnerAuthorized: everyone,
      memory,
    });
    // old: 2 * 0.5^3 = 0.25, fresh: 0.5^(1/3) ~ 0.79.
    expect(ids(ranked)).toEqual(["fresh", "old", "never"]);
  });

  it("gives Needs you and Error a small boost that a recent visit outweighs", () => {
    let memory = emptyPaletteMemory("acct");
    memory = recordVisit(memory, { itemId: "visited", owner: envA }, NOW);
    const items = [
      item("idle", "web-a", { status: "Idle" }),
      item("error", "web-b", { status: "Error" }),
      item("needs", "web-c", { status: "Needs you" }),
      item("visited", "web-d", { status: "Idle" }),
    ];
    const ranked = rankItems(items, {
      query: "web",
      scope: "root",
      now: NOW,
      isOwnerAuthorized: everyone,
      memory,
    });
    expect(ids(ranked)).toEqual(["visited", "error", "needs", "idle"]);
  });

  it("applies the caller's context boost, such as the sidebar computer filter", () => {
    const items = [item("on-a", "web-a"), item("on-b", "web-b", { owner: envB })];
    const ranked = rankItems(items, {
      query: "web",
      scope: "root",
      now: NOW,
      isOwnerAuthorized: everyone,
      contextBoost: (candidate) => (candidate.owner === envB ? 0.3 : 0),
    });
    expect(ids(ranked)).toEqual(["on-b", "on-a"]);
  });

  it("breaks full ties by stable item id regardless of input order", () => {
    const items = [item("space:b", "web"), item("space:c", "web"), item("space:a", "web")];
    const options = { query: "web", scope: "root", now: NOW, isOwnerAuthorized: everyone };
    expect(ids(rankItems(items, options))).toEqual(["space:a", "space:b", "space:c"]);
    expect(ids(rankItems(items.toReversed(), options))).toEqual(["space:a", "space:b", "space:c"]);
  });

  it("excludes items, memory, and choices of owners that are no longer authorized", () => {
    let memory = emptyPaletteMemory("acct");
    memory = recordChoice(
      memory,
      { query: "web", scope: "root", itemId: "revoked", owner: envB },
      NOW,
    );
    memory = recordVisit(memory, { itemId: "revoked", owner: envB }, NOW);
    const items = [item("kept", "web-a"), item("revoked", "web-b", { owner: envB })];
    const ranked = rankItems(items, {
      query: "web",
      scope: "root",
      now: NOW,
      isOwnerAuthorized: (owner) => owner !== envB,
      memory,
    });
    expect(ids(ranked)).toEqual(["kept"]);
  });

  it("orders every authorized item by memory when the query is empty", () => {
    let memory = emptyPaletteMemory("acct");
    memory = recordVisit(memory, { itemId: "b", owner: envA }, NOW);
    const ranked = rankItems([item("a", "alpha"), item("b", "beta")], {
      query: "  ",
      scope: "root",
      now: NOW,
      isOwnerAuthorized: everyone,
      memory,
    });
    expect(ids(ranked)).toEqual(["b", "a"]);
  });
});
