import { describe, expect, it } from "vitest";

import { escapeHint, resolvePaletteKey, type PaletteKeyPress } from "./palette-keys.ts";
import { itemScope } from "./scope.ts";

const press = (key: string, extra: Partial<PaletteKeyPress> = {}): PaletteKeyPress => ({
  key,
  composing: false,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...extra,
});
const spaces = [itemScope("space")];
const sigo = {
  ref: { kind: "space", environmentId: "env-1", coreId: "core-1", spaceId: "sp-1" },
  enterable: true,
} as const;
const shell = {
  ref: { kind: "terminal", environmentId: "env-1", coreId: "core-1", address: "t1" },
  enterable: false,
} as const;
const insideSigo = [{ kind: "inside", container: sigo.ref }] as const;

describe("resolvePaletteKey", () => {
  it("Esc clears the query, then goes back one Scope, then closes", () => {
    expect(resolvePaletteKey(press("Escape"), { query: "sig", stack: spaces })).toEqual({
      kind: "clear-query",
    });
    expect(resolvePaletteKey(press("Escape"), { query: "", stack: spaces })).toEqual({
      kind: "pop-scope",
    });
    expect(resolvePaletteKey(press("Escape"), { query: "", stack: [] })).toEqual({ kind: "close" });
  });

  it("Tab on a typed Scope name locks it as a chip and clears the query", () => {
    expect(resolvePaletteKey(press("Tab"), { query: "Spaces", stack: [] })).toEqual({
      kind: "push-scope",
      scope: itemScope("space"),
    });
  });

  it("Tab with nothing deeper keeps normal focus movement", () => {
    expect(resolvePaletteKey(press("Tab"), { query: "sig", stack: [] })).toBeUndefined();
    expect(resolvePaletteKey(press("Tab"), { query: "", stack: [] })).toBeUndefined();
    expect(
      resolvePaletteKey(press("Tab", { shiftKey: true }), { query: "Spaces", stack: [] }),
    ).toBeUndefined();
    expect(resolvePaletteKey(press("Tab"), { query: "Spaces", stack: spaces })).toBeUndefined();
  });

  it("Tab on a selected Space goes inside it, from the root or the Spaces Scope (SIGO-743)", () => {
    const inside = { kind: "push-scope", scope: { kind: "inside", container: sigo.ref } };
    expect(resolvePaletteKey(press("Tab"), { query: "", stack: [], selected: sigo })).toEqual(
      inside,
    );
    expect(resolvePaletteKey(press("Tab"), { query: "si", stack: spaces, selected: sigo })).toEqual(
      inside,
    );
  });

  it("Tab prefers a typed Scope name over the selected item, and keeps focus movement on items without an inside", () => {
    expect(resolvePaletteKey(press("Tab"), { query: "Spaces", stack: [], selected: sigo })).toEqual(
      { kind: "push-scope", scope: itemScope("space") },
    );
    expect(
      resolvePaletteKey(press("Tab"), { query: "", stack: insideSigo, selected: shell }),
    ).toBeUndefined();
    expect(
      resolvePaletteKey(press("Tab", { shiftKey: true }), { query: "", stack: [], selected: sigo }),
    ).toBeUndefined();
  });

  it("Esc inside a Space clears the query, goes back to where Tab entered, then closes (SIGO-743)", () => {
    const stack = [...spaces, ...insideSigo];
    expect(resolvePaletteKey(press("Escape"), { query: "co", stack })).toEqual({
      kind: "clear-query",
    });
    expect(resolvePaletteKey(press("Escape"), { query: "", stack })).toEqual({
      kind: "pop-scope",
    });
  });

  it("Backspace on an empty query removes the chip; otherwise it edits text", () => {
    expect(resolvePaletteKey(press("Backspace"), { query: "", stack: spaces })).toEqual({
      kind: "pop-scope",
    });
    expect(resolvePaletteKey(press("Backspace"), { query: "s", stack: spaces })).toBeUndefined();
    expect(resolvePaletteKey(press("Backspace"), { query: "", stack: [] })).toBeUndefined();
    expect(
      resolvePaletteKey(press("Backspace", { metaKey: true }), { query: "", stack: spaces }),
    ).toBeUndefined();
  });

  it("Esc in the action panel goes back to the list before clearing, popping, or closing (SIGO-741)", () => {
    for (const state of [
      { query: "sig", stack: spaces },
      { query: "", stack: spaces },
      { query: "", stack: [] },
    ]) {
      expect(resolvePaletteKey(press("Escape"), { ...state, actionsOpen: true })).toEqual({
        kind: "close-actions",
      });
    }
    expect(
      resolvePaletteKey(press("Backspace"), { query: "", stack: spaces, actionsOpen: true }),
    ).toBeUndefined();
    expect(
      resolvePaletteKey(press("Tab"), { query: "Spaces", stack: [], actionsOpen: true }),
    ).toBeUndefined();
    expect(
      resolvePaletteKey(press("Escape", { composing: true }), {
        query: "",
        stack: [],
        actionsOpen: true,
      }),
    ).toBeUndefined();
  });

  it("leaves every key to the IME while it composes", () => {
    for (const key of ["Escape", "Tab", "Backspace", "Enter"]) {
      expect(
        resolvePaletteKey(press(key, { composing: true }), { query: "", stack: spaces }),
      ).toBeUndefined();
    }
    expect(
      resolvePaletteKey(press("Tab", { composing: true }), { query: "Spaces", stack: [] }),
    ).toBeUndefined();
  });
});

describe("escapeHint", () => {
  it("names what the next key does in the footer", () => {
    expect(escapeHint({ query: "sig", stack: [] })).toBe("esc Clear");
    expect(escapeHint({ query: "sig", stack: spaces })).toBe("esc Clear");
    expect(escapeHint({ query: "", stack: spaces })).toBe("⌫ All results");
    expect(escapeHint({ query: "", stack: [] })).toBe("esc Close");
    expect(escapeHint({ query: "sig", stack: spaces, actionsOpen: true })).toBe("esc Back");
    expect(escapeHint({ query: "", stack: insideSigo })).toBe("esc Back");
    expect(escapeHint({ query: "co", stack: insideSigo })).toBe("esc Clear");
  });
});
