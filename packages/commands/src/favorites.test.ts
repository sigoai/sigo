import { describe, expect, it } from "vitest";

import {
  addFavorite,
  emptyFavorites,
  forgetUnauthorizedFavorites,
  isFavorite,
  listFavorites,
  parseFavorites,
  removeFavorite,
  serializeFavorites,
} from "./favorites.ts";
import { ownerKey } from "./owner.ts";

const envA = ownerKey({ kind: "environment", environmentId: "env-a" });
const workspace = ownerKey({ kind: "workspace", workspaceId: "w1" });
const everyone = () => true;

describe("Favorites", () => {
  it("keeps insertion order and ignores duplicates", () => {
    let favorites = emptyFavorites("acct");
    favorites = addFavorite(favorites, { itemId: "space:1", owner: envA });
    favorites = addFavorite(favorites, { itemId: "task:9", owner: workspace });
    favorites = addFavorite(favorites, { itemId: "space:1", owner: envA });
    expect(
      listFavorites(favorites, { isOwnerAuthorized: everyone }).map((entry) => entry.itemId),
    ).toEqual(["space:1", "task:9"]);
    expect(isFavorite(favorites, "task:9", { isOwnerAuthorized: everyone })).toBe(true);
  });

  it("removes an item without touching the previous value", () => {
    const before = addFavorite(emptyFavorites("acct"), { itemId: "space:1", owner: envA });
    const after = removeFavorite(before, "space:1");
    expect(listFavorites(after, { isOwnerAuthorized: everyone })).toEqual([]);
    expect(listFavorites(before, { isOwnerAuthorized: everyone })).toHaveLength(1);
  });

  it("hides Favorites of revoked owners on read and removes them on cleanup", () => {
    let favorites = emptyFavorites("acct");
    favorites = addFavorite(favorites, { itemId: "space:1", owner: envA });
    favorites = addFavorite(favorites, { itemId: "task:9", owner: workspace });
    const withoutWorkspace = (owner: string) => owner !== workspace;

    expect(
      listFavorites(favorites, { isOwnerAuthorized: withoutWorkspace }).map(
        (entry) => entry.itemId,
      ),
    ).toEqual(["space:1"]);
    expect(isFavorite(favorites, "task:9", { isOwnerAuthorized: withoutWorkspace })).toBe(false);
    expect(forgetUnauthorizedFavorites(favorites, withoutWorkspace).items).toEqual([
      { itemId: "space:1", owner: envA },
    ]);
  });

  it("round-trips through JSON and fails closed for malformed data or another account", () => {
    const favorites = addFavorite(emptyFavorites("acct"), { itemId: "space:1", owner: envA });
    expect(parseFavorites(serializeFavorites(favorites), "acct")).toEqual(favorites);
    expect(parseFavorites(serializeFavorites(favorites), "other")).toEqual(emptyFavorites("other"));
    expect(parseFavorites("[]", "acct")).toEqual(emptyFavorites("acct"));
    expect(parseFavorites(null, "acct")).toEqual(emptyFavorites("acct"));
  });
});
