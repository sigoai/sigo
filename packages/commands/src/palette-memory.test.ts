import { describe, expect, it } from "vitest";

import { ownerKey } from "./owner.ts";
import {
  chosenItemId,
  emptyPaletteMemory,
  forgetUnauthorized,
  PALETTE_MEMORY_CHOICE_LIMIT,
  PALETTE_MEMORY_HALF_LIFE_MS,
  parsePaletteMemory,
  recentVisits,
  recordChoice,
  recordVisit,
  serializePaletteMemory,
  visitScore,
} from "./palette-memory.ts";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 11, 1);
const envA = ownerKey({ kind: "environment", environmentId: "env-a" });
const envB = ownerKey({ kind: "environment", environmentId: "env-b" });
const everyone = () => true;

describe("ownerKey", () => {
  it("separates Environment, Workspace, and account owners", () => {
    expect(ownerKey({ kind: "environment", environmentId: "e1" })).toBe("environment:e1");
    expect(ownerKey({ kind: "workspace", workspaceId: "w1" })).toBe("workspace:w1");
    expect(ownerKey({ kind: "account" })).toBe("account");
  });
});

describe("visit score", () => {
  it("halves every three days and accumulates with new visits", () => {
    expect(PALETTE_MEMORY_HALF_LIFE_MS).toBe(3 * DAY);
    const memory = recordVisit(emptyPaletteMemory("acct"), { itemId: "space:1", owner: envA }, T0);
    const read = { isOwnerAuthorized: everyone };
    expect(visitScore(memory, "space:1", { ...read, now: T0 })).toBe(1);
    expect(visitScore(memory, "space:1", { ...read, now: T0 + 3 * DAY })).toBeCloseTo(0.5);
    expect(visitScore(memory, "space:1", { ...read, now: T0 + 6 * DAY })).toBeCloseTo(0.25);

    const again = recordVisit(memory, { itemId: "space:1", owner: envA }, T0 + 3 * DAY);
    expect(visitScore(again, "space:1", { ...read, now: T0 + 3 * DAY })).toBeCloseTo(1.5);
    expect(visitScore(again, "space:unknown", { ...read, now: T0 })).toBe(0);
  });

  it("does not mutate the previous memory", () => {
    const before = emptyPaletteMemory("acct");
    recordVisit(before, { itemId: "space:1", owner: envA }, T0);
    expect(before.visits).toEqual([]);
  });

  it("reads zero for items whose owner is no longer authorized", () => {
    const memory = recordVisit(emptyPaletteMemory("acct"), { itemId: "space:1", owner: envA }, T0);
    const onlyB = (owner: string) => owner === envB;
    expect(visitScore(memory, "space:1", { isOwnerAuthorized: onlyB, now: T0 })).toBe(0);
  });
});

describe("recentVisits", () => {
  it("lists visits by last visit time and drops unauthorized owners", () => {
    let memory = emptyPaletteMemory("acct");
    memory = recordVisit(memory, { itemId: "space:1", owner: envA }, T0);
    memory = recordVisit(memory, { itemId: "space:2", owner: envB }, T0 + HOUR);
    memory = recordVisit(memory, { itemId: "space:3", owner: envA }, T0 + 2 * HOUR);
    memory = recordVisit(memory, { itemId: "space:1", owner: envA }, T0 + 3 * HOUR);

    const all = recentVisits(memory, { isOwnerAuthorized: everyone });
    expect(all.map((visit) => visit.itemId)).toEqual(["space:1", "space:3", "space:2"]);
    expect(all[0]?.visitedAt).toBe(T0 + 3 * HOUR);

    const withoutB = recentVisits(memory, {
      isOwnerAuthorized: (owner) => owner !== envB,
      limit: 1,
    });
    expect(withoutB.map((visit) => visit.itemId)).toEqual(["space:1"]);
  });
});

describe("query choices", () => {
  it("remembers the item chosen for a normalized query within one Scope", () => {
    const memory = recordChoice(
      emptyPaletteMemory("acct"),
      { query: "  Web ", scope: "root", itemId: "space:2", owner: envA },
      T0,
    );
    const read = { isOwnerAuthorized: everyone };
    expect(chosenItemId(memory, { ...read, query: "web", scope: "root" })).toBe("space:2");
    expect(chosenItemId(memory, { ...read, query: "web", scope: "spaces" })).toBeNull();
    expect(chosenItemId(memory, { ...read, query: "we", scope: "root" })).toBeNull();
    expect(
      chosenItemId(memory, { isOwnerAuthorized: () => false, query: "web", scope: "root" }),
    ).toBeNull();
  });

  it("keeps the latest choice for the same query and Scope", () => {
    let memory = emptyPaletteMemory("acct");
    memory = recordChoice(memory, { query: "web", scope: "root", itemId: "a", owner: envA }, T0);
    memory = recordChoice(
      memory,
      { query: "web", scope: "root", itemId: "b", owner: envA },
      T0 + 1,
    );
    expect(memory.choices).toHaveLength(1);
    expect(chosenItemId(memory, { isOwnerAuthorized: everyone, query: "web", scope: "root" })).toBe(
      "b",
    );
  });

  it("ignores empty queries", () => {
    const memory = recordChoice(
      emptyPaletteMemory("acct"),
      { query: "  ", scope: "root", itemId: "a", owner: envA },
      T0,
    );
    expect(memory.choices).toEqual([]);
  });

  it("evicts the least recently used choice beyond 500 entries", () => {
    expect(PALETTE_MEMORY_CHOICE_LIMIT).toBe(500);
    let memory = emptyPaletteMemory("acct");
    for (let index = 0; index < 500; index += 1) {
      memory = recordChoice(
        memory,
        { query: `q${index}`, scope: "root", itemId: `item:${index}`, owner: envA },
        T0 + index,
      );
    }
    // Reusing q0 refreshes it, so q1 becomes the least recently used entry.
    memory = recordChoice(
      memory,
      { query: "q0", scope: "root", itemId: "item:0", owner: envA },
      T0 + 600,
    );
    memory = recordChoice(
      memory,
      { query: "new", scope: "root", itemId: "item:new", owner: envA },
      T0 + 601,
    );

    const read = { isOwnerAuthorized: everyone, scope: "root" };
    expect(memory.choices).toHaveLength(500);
    expect(chosenItemId(memory, { ...read, query: "q0" })).toBe("item:0");
    expect(chosenItemId(memory, { ...read, query: "q1" })).toBeNull();
    expect(chosenItemId(memory, { ...read, query: "q2" })).toBe("item:2");
    expect(chosenItemId(memory, { ...read, query: "new" })).toBe("item:new");
  });
});

describe("forgetUnauthorized", () => {
  it("physically removes visits and choices of revoked owners", () => {
    let memory = emptyPaletteMemory("acct");
    memory = recordVisit(memory, { itemId: "space:1", owner: envA }, T0);
    memory = recordVisit(memory, { itemId: "space:2", owner: envB }, T0);
    memory = recordChoice(
      memory,
      { query: "one", scope: "root", itemId: "space:1", owner: envA },
      T0,
    );
    memory = recordChoice(
      memory,
      { query: "two", scope: "root", itemId: "space:2", owner: envB },
      T0,
    );

    const pruned = forgetUnauthorized(memory, (owner) => owner !== envA);
    expect(pruned.visits.map((visit) => visit.itemId)).toEqual(["space:2"]);
    expect(pruned.choices.map((choice) => choice.itemId)).toEqual(["space:2"]);
  });
});

describe("serialization", () => {
  it("round-trips through JSON", () => {
    let memory = emptyPaletteMemory("acct");
    memory = recordVisit(memory, { itemId: "space:1", owner: envA }, T0);
    memory = recordChoice(
      memory,
      { query: "web", scope: "root", itemId: "space:1", owner: envA },
      T0,
    );
    expect(parsePaletteMemory(serializePaletteMemory(memory), "acct")).toEqual(memory);
  });

  it("fails closed to empty memory for malformed data or another account", () => {
    const memory = recordVisit(emptyPaletteMemory("acct"), { itemId: "space:1", owner: envA }, T0);
    expect(parsePaletteMemory(serializePaletteMemory(memory), "other")).toEqual(
      emptyPaletteMemory("other"),
    );
    expect(parsePaletteMemory("{not json", "acct")).toEqual(emptyPaletteMemory("acct"));
    expect(parsePaletteMemory(JSON.stringify({ version: 1, accountId: "acct" }), "acct")).toEqual(
      emptyPaletteMemory("acct"),
    );
    expect(parsePaletteMemory(null, "acct")).toEqual(emptyPaletteMemory("acct"));
  });
});
