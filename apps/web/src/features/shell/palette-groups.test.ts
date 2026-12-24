import {
  authorizeOwners,
  emptyPaletteMemory,
  itemOwner,
  itemRefKey,
  recordChoice,
  recordVisit,
  type PaletteItem,
  type PaletteMemory,
} from "@sigo/commands";
import { expect, test } from "vitest";

import { paletteGroups } from "./palette-groups.ts";

const NOW = 1_800_000_000_000;
const terminal = (address: string, title: string, extra: Partial<PaletteItem> = {}) =>
  ({
    ref: { kind: "terminal", environmentId: "mac", coreId: "core", address },
    title,
    searchTerms: [],
    primaryCommand: "open-terminal",
    enterable: false,
    ...extra,
  }) satisfies PaletteItem;
const command = (commandId: string, title: string, unavailable?: string): PaletteItem => ({
  ref: { kind: "command", commandId },
  title,
  searchTerms: [],
  ...(unavailable && { accessories: { unavailable } }),
  primaryCommand: commandId,
  enterable: false,
});

const build = terminal("t1", "Build log");
const buildServer = terminal("t2", "Build server");
const waiting = terminal("t3", "Fix the login", { accessories: { agentState: "Needs you" } });
const revoked: PaletteItem = {
  ...build,
  title: "Build on the old computer",
  ref: { kind: "terminal", environmentId: "revoked", coreId: "core", address: "t9" },
};
const newTab = command("new-tab", "New tab");
const splitRight = command("split-right", "Split right", "Requires a terminal in this tab");
const items = [build, buildServer, waiting, revoked, newTab, splitRight];

const visit = (memory: PaletteMemory, { ref }: PaletteItem, at: number) =>
  recordVisit(memory, { itemId: itemRefKey(ref), owner: itemOwner(ref) }, at);

function titles(
  query: string,
  memory: PaletteMemory = emptyPaletteMemory("me"),
  current?: PaletteItem,
) {
  return paletteGroups({
    items,
    query,
    scope: undefined,
    now: NOW,
    memory,
    current: current && itemRefKey(current.ref),
    isOwnerAuthorized: authorizeOwners({ environmentIds: ["mac"], workspaceIds: [] }),
  }).map(({ label, results }) => [label, results.map(({ item }) => item.title)]);
}

test("without a query: Recent with the last one first, then Needs you, then what can be done now", () => {
  const memory = [build, newTab, buildServer].reduce(
    (current, item, index) => visit(current, item, NOW - 1_000 + index),
    emptyPaletteMemory("me"),
  );
  expect(titles("", memory, buildServer)).toEqual([
    ["Recent", ["New tab", "Build log"]],
    ["Needs you", ["Fix the login"]],
    ["Everything else", ["Build server"]],
  ]);
});

test("the one that was used comes first among equal matches, and a choice wins for its query", () => {
  const used = visit(emptyPaletteMemory("me"), buildServer, NOW - 1_000);
  expect(titles("build", used)).toEqual([["Results", ["Build server", "Build log"]]]);
  const chosen = recordChoice(
    used,
    {
      query: "build",
      scope: "root",
      itemId: itemRefKey(build.ref),
      owner: itemOwner(build.ref),
    },
    NOW,
  );
  expect(titles("build", chosen)).toEqual([["Results", ["Build log", "Build server"]]]);
});

test("a computer that took back its trust is in no list, also not in Recent", () => {
  const memory = visit(emptyPaletteMemory("me"), revoked, NOW);
  expect(JSON.stringify([titles("", memory), titles("old", memory)])).not.toContain("old computer");
});

test("a Command that cannot run now is found by its name, with its reason", () => {
  expect(titles("split")).toEqual([["Results", ["Split right"]]]);
  expect(titles("nothing like this")).toEqual([]);
});
