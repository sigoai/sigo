import { itemRefKey, type ItemRef } from "@sigo/commands";
import { afterEach, describe, expect, it } from "vitest";

import {
  forgetPaletteFavorites,
  forgetRawEmailPaletteFavorites,
  readPaletteFavorites,
  togglePaletteFavorite,
} from "./palette-favorites.ts";

const alice = { origin: "https://sigo.example", accountId: "user-alice" };
const bob = { origin: "https://sigo.example", accountId: "user-bob" };
const space: ItemRef = { kind: "space", environmentId: "env-a", coreId: "c1", spaceId: "sp-1" };
const task: ItemRef = { kind: "task", workspaceId: "ws-1", taskId: "t-1" };
const command: ItemRef = { kind: "command", commandId: "add-phone" };

afterEach(() => localStorage.clear());

describe("palette Favorites", () => {
  it("persists an added Favorite at once, in the order added, for this account only", () => {
    expect(togglePaletteFavorite(alice, space)).toBe(true);
    expect(togglePaletteFavorite(alice, command)).toBe(true);
    const stored = localStorage.getItem(
      "sigo:palette-favorites:v1:https%3A%2F%2Fsigo.example:user-alice",
    );
    expect(stored).not.toBeNull();
    expect(JSON.parse(stored!)).toEqual({
      version: 1,
      accountId: "user-alice",
      items: [
        { itemId: '["space","env-a","c1","sp-1"]', owner: "environment:env-a" },
        { itemId: '["command","add-phone"]', owner: "account" },
      ],
    });
    expect(readPaletteFavorites(bob).items).toEqual([]);
  });

  it("removes a Favorite when toggled again", () => {
    togglePaletteFavorite(alice, space);
    expect(togglePaletteFavorite(alice, space)).toBe(false);
    expect(readPaletteFavorites(alice).items).toEqual([]);
  });

  it("ignores another account's or malformed stored data", () => {
    localStorage.setItem(
      "sigo:palette-favorites:v1:https%3A%2F%2Fsigo.example:user-alice",
      JSON.stringify({
        version: 1,
        accountId: "user-bob",
        items: [{ itemId: "x", owner: "account" }],
      }),
    );
    expect(readPaletteFavorites(alice).items).toEqual([]);
    localStorage.setItem(
      "sigo:palette-favorites:v1:https%3A%2F%2Fsigo.example:user-alice",
      "{not json",
    );
    expect(readPaletteFavorites(alice).items).toEqual([]);
  });

  it("forgets the revoked Environment's and the departed Workspace's Favorites, and everything on sign-out", () => {
    togglePaletteFavorite(alice, space);
    togglePaletteFavorite(alice, task);
    togglePaletteFavorite(alice, command);
    togglePaletteFavorite(bob, space);

    forgetPaletteFavorites({ kind: "environment", origin: alice.origin, environmentId: "env-a" });
    expect(readPaletteFavorites(alice).items.map(({ itemId }) => itemId)).toEqual([
      itemRefKey(task),
      itemRefKey(command),
    ]);
    expect(readPaletteFavorites(bob).items).toEqual([]);

    forgetPaletteFavorites({ kind: "workspace", origin: alice.origin, workspaceId: "ws-1" });
    expect(readPaletteFavorites(alice).items.map(({ itemId }) => itemId)).toEqual([
      itemRefKey(command),
    ]);

    const other = { origin: "https://other.example", accountId: "user-alice" };
    togglePaletteFavorite(other, command);
    forgetPaletteFavorites({ kind: "service", origin: alice.origin });
    expect(readPaletteFavorites(alice).items).toEqual([]);
    expect(readPaletteFavorites(other).items).toHaveLength(1);
  });

  it("drops Favorites stored under a raw Desktop email and keeps hashed accounts", () => {
    const raw = "sigo:palette-favorites:v1:https%3A%2F%2Fsigo.example:email%3Aleen%40example.com";
    localStorage.setItem(
      raw,
      JSON.stringify({ version: 1, accountId: "email:leen@example.com", items: [] }),
    );
    const hashed = { origin: alice.origin, accountId: "email:0a1b2c3d" };
    togglePaletteFavorite(hashed, command);
    togglePaletteFavorite(alice, command);

    forgetRawEmailPaletteFavorites(alice.origin);

    expect(localStorage.getItem(raw)).toBeNull();
    expect(readPaletteFavorites(hashed).items).toHaveLength(1);
    expect(readPaletteFavorites(alice).items).toHaveLength(1);
  });
});
