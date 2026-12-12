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
  });
});
