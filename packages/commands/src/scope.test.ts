import { describe, expect, it } from "vitest";

import type { PaletteItem } from "./palette-item.ts";
import {
  currentScope,
  itemScope,
  itemsInScope,
  popScope,
  pushScope,
  scopeByName,
  scopeKey,
  scopeLabel,
  scopePlaceholder,
  splitScopePrefix,
  type ScopeStack,
} from "./scope.ts";

const space: PaletteItem = {
  ref: { kind: "space", environmentId: "e1", coreId: "c1", spaceId: "s1" },
  title: "sigo",
  searchTerms: [],
  primaryCommand: "open-space",
  enterable: true,
};
const command: PaletteItem = {
  ref: { kind: "command", commandId: "new-tab" },
  title: "New tab",
  searchTerms: [],
  primaryCommand: "new-tab",
  enterable: false,
};

describe("Scope stack", () => {
  it("starts at the root and goes back one level at a time", () => {
    const root: ScopeStack = [];
    expect(currentScope(root)).toBeUndefined();
    const spaces = pushScope(root, itemScope("space"));
    const inside = pushScope(spaces, { kind: "inside", container: space.ref });
    expect(currentScope(inside)).toEqual({ kind: "inside", container: space.ref });
    expect(popScope(inside)).toEqual([{ kind: "items", itemKind: "space" }]);
    expect(popScope(popScope(inside))).toEqual([]);
    expect(popScope([])).toEqual([]);
    expect(root).toEqual([]);
  });

  it("does not stack the Scope that is already current", () => {
    const spaces = pushScope([], itemScope("space"));
    expect(pushScope(spaces, itemScope("space"))).toBe(spaces);
  });

  it("keys Scopes for Palette memory without names", () => {
    expect(scopeKey(undefined)).toBe("root");
    expect(scopeKey(itemScope("command"))).toBe("items:command");
    expect(scopeKey({ kind: "inside", container: space.ref })).toBe(
      'inside:["space","e1","c1","s1"]',
    );
  });
});

describe("Scope names", () => {
  it("locks a kind Scope by its typed name, singular or plural, in any case", () => {
    expect(scopeByName("Spaces")).toEqual(itemScope("space"));
    expect(scopeByName("  space ")).toEqual(itemScope("space"));
    expect(scopeByName("COMMANDS")).toEqual(itemScope("command"));
    expect(scopeByName("bots")).toEqual(itemScope("bot"));
    expect(scopeByName("Tasks")).toEqual(itemScope("task"));
    expect(scopeByName("terminals")).toEqual(itemScope("terminal"));
  });

  it("does not lock partial names, other words, or kinds without a Scope", () => {
    expect(scopeByName("spa")).toBeUndefined();
    expect(scopeByName("sigo")).toBeUndefined();
    expect(scopeByName("")).toBeUndefined();
    expect(scopeByName("documents")).toBeUndefined();
  });

  it("names the chip and the placeholder", () => {
    expect(scopeLabel(itemScope("space"))).toBe("Spaces");
    expect(scopePlaceholder(itemScope("space"))).toBe("Search Spaces");
    expect(scopeLabel({ kind: "inside", container: space.ref }, "sigo")).toBe("sigo");
    expect(scopePlaceholder({ kind: "inside", container: space.ref }, "sigo")).toBe(
      "Search in sigo",
    );
  });
});

describe("Scope prefixes", () => {
  it("turns >, @, and # at the start of a root query into Commands, Bots, and Tasks", () => {
    expect(splitScopePrefix(">new tab")).toEqual({ scope: itemScope("command"), query: "new tab" });
    expect(splitScopePrefix("@")).toEqual({ scope: itemScope("bot"), query: "" });
    expect(splitScopePrefix("#SIGO-7")).toEqual({ scope: itemScope("task"), query: "SIGO-7" });
  });

  it("leaves other queries alone", () => {
    expect(splitScopePrefix("a>b")).toBeUndefined();
    expect(splitScopePrefix(" >x")).toBeUndefined();
    expect(splitScopePrefix("")).toBeUndefined();
  });
});

describe("itemsInScope", () => {
  it("keeps every item at the root and one kind in a kind Scope", () => {
    expect(itemsInScope([space, command], undefined)).toEqual([space, command]);
    expect(itemsInScope([space, command], itemScope("command"))).toEqual([command]);
  });
});
