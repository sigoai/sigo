import { describe, expect, it } from "vitest";

import { itemRefKey } from "./item-ref.ts";
import { authorizeOwners } from "./owner.ts";
import type { PaletteItem } from "./palette-item.ts";
import { emptyPaletteMemory, recordVisit } from "./palette-memory.ts";
import { rankPaletteItems } from "./palette-results.ts";
import { orderSpacesScope, spacesScopePreselected } from "./spaces-scope.ts";

const NOW = Date.UTC(2026, 11, 13);
const MINUTE = 60_000;
const isOwnerAuthorized = authorizeOwners({ environmentIds: ["env-a"], workspaceIds: [] });

function space(spaceId: string, title: string, extra: Partial<PaletteItem> = {}): PaletteItem {
  return {
    ref: { kind: "space", environmentId: "env-a", coreId: "core", spaceId },
    title,
    searchTerms: [],
    primaryCommand: "open-space",
    enterable: true,
    ...extra,
  };
}

const berth = space("sp-berth", "berth");
const cedar = space("sp-cedar", "cedar");
const edgex = space("sp-edgex", "edgex-web");
const mobile = space("sp-mobile", "sigo-mobile", {
  accessories: { unavailable: "Computer offline" },
});
const sigo = space("sp-sigo", "sigo");
const items = [berth, cedar, edgex, mobile, sigo];

/** Memory with visits in the given order, oldest first, one minute apart. */
function visited(...visits: PaletteItem[]) {
  return visits.reduce(
    (memory, item, index) =>
      recordVisit(
        memory,
        { itemId: itemRefKey(item.ref), owner: "environment:env-a" },
        NOW - (visits.length - index) * MINUTE,
      ),
    emptyPaletteMemory("acct"),
  );
}

function ordered(query: string, memory = visited(cedar, berth, edgex, sigo)) {
  const ranked = rankPaletteItems(items, {
    query,
    now: NOW,
    isOwnerAuthorized,
    memory,
    scope: "items:space",
  });
  return orderSpacesScope(ranked, {
    query,
    memory,
    current: itemRefKey(sigo.ref),
    isOwnerAuthorized,
  });
}

describe("orderSpacesScope", () => {
  it("lists Spaces most recently used first and the current Space last, labelled Current", () => {
    const results = ordered("");
    expect(results.map(({ item }) => item.title)).toEqual([
      "edgex-web",
      "berth",
      "cedar",
      "sigo-mobile",
      "sigo",
    ]);
    expect(results.map(({ current }) => current ?? false)).toEqual([
      false,
      false,
      false,
      false,
      true,
    ]);
  });

  it("keeps match ranking for a typed query but still puts the current Space last", () => {
    expect(ordered("sigo").map(({ item }) => item.title)).toEqual(["sigo-mobile", "sigo"]);
  });

  it("preselects the previous Space, or the next one that can still be opened", () => {
    expect(spacesScopePreselected(ordered(""))).toBe(itemRefKey(edgex.ref));
    const offlineFirst = ordered("", visited(berth, mobile, sigo));
    expect(offlineFirst[0]?.item.title).toBe("sigo-mobile");
    expect(spacesScopePreselected(offlineFirst)).toBe(itemRefKey(berth.ref));
    expect(spacesScopePreselected([])).toBeUndefined();
  });
});
