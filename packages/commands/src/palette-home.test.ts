import { describe, expect, it } from "vitest";

import { addFavorite, emptyFavorites } from "./favorites.ts";
import { itemRefKey } from "./item-ref.ts";
import { authorizeOwners } from "./owner.ts";
import { paletteHome } from "./palette-home.ts";
import type { PaletteItem } from "./palette-item.ts";
import { emptyPaletteMemory, recordChoice, recordVisit } from "./palette-memory.ts";
import { rankPaletteItems } from "./palette-results.ts";

const NOW = Date.UTC(2026, 11, 13);
const MINUTE = 60_000;
const everyone = authorizeOwners({ environmentIds: ["env-a", "env-b"], workspaceIds: ["ws-1"] });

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

function terminal(address: string, title: string, extra: Partial<PaletteItem> = {}): PaletteItem {
  return {
    ref: { kind: "terminal", environmentId: "env-b", coreId: "core", address },
    title,
    searchTerms: [],
    primaryCommand: "open-terminal",
    enterable: false,
    ...extra,
  };
}

const command: PaletteItem = {
  ref: { kind: "command", commandId: "add-phone" },
  title: "Add phone",
  searchTerms: [],
  primaryCommand: "add-phone",
  enterable: false,
};

const alpha = space("sp-a", "alpha");
const beta = space("sp-b", "beta");
const gamma = space("sp-c", "gamma");
const waiting = terminal("t-1", "claude", { accessories: { agentState: "Needs you" } });
const working = terminal("t-2", "codex", { accessories: { agentState: "In progress" } });
const items = [alpha, beta, gamma, waiting, working, command];

/** Memory with visits in the given order, oldest first, one minute apart. */
function visited(...visits: PaletteItem[]) {
  return visits.reduce(
    (memory, item, index) =>
      recordVisit(
        memory,
        { itemId: itemRefKey(item.ref), owner: ownerOf(item) },
        NOW - (visits.length - index) * MINUTE,
      ),
    emptyPaletteMemory("acct"),
  );
}

function ownerOf(item: PaletteItem) {
  return item.ref.kind === "space"
    ? "environment:env-a"
    : item.ref.kind === "terminal"
      ? "environment:env-b"
      : "account";
}

function titles(home: ReturnType<typeof paletteHome>) {
  return home.groups.map((group) => [group.label, group.results.map(({ item }) => item.title)]);
}

describe("paletteHome", () => {
  it("lists Recent, Needs you, then Favorites and preselects the previous destination", () => {
    const favorites = addFavorite(emptyFavorites("acct"), {
      itemId: itemRefKey(command.ref),
      owner: "account",
    });
    const home = paletteHome(items, {
      memory: visited(gamma, alpha, beta),
      favorites,
      current: itemRefKey(beta.ref),
      isOwnerAuthorized: everyone,
    });
    expect(titles(home)).toEqual([
      ["Recent", ["alpha", "gamma"]],
      ["Needs you", ["claude"]],
      ["Favorites", ["Add phone"]],
    ]);
    expect(home.preselected).toBe(itemRefKey(alpha.ref));
  });

  it("does not preselect the current destination or an unavailable previous one", () => {
    const offline = space("sp-a", "alpha", { accessories: { unavailable: "Computer offline" } });
    const home = paletteHome([offline, beta, gamma], {
      memory: visited(gamma, offline, beta),
      current: itemRefKey(beta.ref),
      isOwnerAuthorized: everyone,
    });
    expect(titles(home)).toEqual([["Recent", ["alpha", "gamma"]]]);
    expect(home.preselected).toBeUndefined();
  });

  it("leaves the list unselected without a previous destination but keeps the other groups", () => {
    const home = paletteHome(items, {
      memory: visited(beta),
      current: itemRefKey(beta.ref),
      isOwnerAuthorized: everyone,
    });
    expect(titles(home)).toEqual([["Needs you", ["claude"]]]);
    expect(home.preselected).toBeUndefined();
  });

  it("skips visits whose item no longer exists and shows each item once", () => {
    const gone = space("sp-gone", "deleted");
    const home = paletteHome(items, {
      memory: visited(waiting, gone),
      isOwnerAuthorized: everyone,
    });
    expect(titles(home)).toEqual([["Recent", ["claude"]]]);
    expect(home.preselected).toBe(itemRefKey(waiting.ref));
  });

  it("hides items, visits, and Favorites of owners that are no longer authorized", () => {
    const onlyA = authorizeOwners({ environmentIds: ["env-a"], workspaceIds: [] });
    const favorites = addFavorite(emptyFavorites("acct"), {
      itemId: itemRefKey(working.ref),
      owner: "environment:env-b",
    });
    const home = paletteHome(items, {
      memory: visited(waiting, alpha),
      favorites,
      isOwnerAuthorized: onlyA,
    });
    expect(titles(home)).toEqual([["Recent", ["alpha"]]]);
  });

  it("caps Recent at eight rows", () => {
    const many = Array.from({ length: 12 }, (_, index) => space(`sp-${index}`, `space ${index}`));
    const home = paletteHome(many, { memory: visited(...many), isOwnerAuthorized: everyone });
    expect(home.groups[0]?.results).toHaveLength(8);
    expect(home.groups[0]?.results[0]?.item.title).toBe("space 11");
  });
});

describe("Palette memory in the Results list", () => {
  it("puts the item chosen for the same query first within its tier, never above a better tier", () => {
    const apiWeb = space("sp-1", "api-web");
    const apiServer = space("sp-2", "api-server");
    const api = space("sp-3", "api");
    const memory = recordChoice(
      emptyPaletteMemory("acct"),
      {
        query: " API ",
        scope: "root",
        itemId: itemRefKey(apiServer.ref),
        owner: "environment:env-a",
      },
      NOW,
    );
    const ranked = rankPaletteItems([apiWeb, apiServer, api], {
      query: "api",
      now: NOW,
      memory,
      isOwnerAuthorized: everyone,
    }).map(({ item }) => item.title);
    expect(ranked).toEqual(["api", "api-server", "api-web"]);
    const otherScope = rankPaletteItems([apiWeb, apiServer], {
      query: "api",
      scope: "items:space",
      now: NOW,
      memory,
      isOwnerAuthorized: everyone,
    }).map(({ item }) => item.title);
    // The choice was made at the root, so another Scope keeps the plain order.
    expect(otherScope).toEqual(["api-web", "api-server"]);
  });
});

describe("Open Workspace boost", () => {
  it("ranks the open Workspace's Tasks first among equal matches without hiding others", () => {
    const task = (workspaceId: string, taskId: string, title: string): PaletteItem => ({
      ref: { kind: "task", workspaceId, taskId },
      title,
      searchTerms: [],
      primaryCommand: "open-task",
      enterable: false,
    });
    const isOwnerAuthorized = authorizeOwners({
      environmentIds: [],
      workspaceIds: ["ws-1", "ws-2"],
    });
    const titlesFor = (boostWorkspaceId?: string) =>
      rankPaletteItems([task("ws-1", "a", "deploy web"), task("ws-2", "b", "deploy api")], {
        query: "deploy",
        now: NOW,
        isOwnerAuthorized,
        boostWorkspaceId,
      }).map(({ item }) => item.title);
    expect(titlesFor()).toEqual(["deploy web", "deploy api"]);
    expect(titlesFor("ws-2")).toEqual(["deploy api", "deploy web"]);
  });
});
