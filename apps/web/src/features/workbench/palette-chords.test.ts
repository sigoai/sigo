import { describe, expect, it } from "vitest";

import { actionPanelChord, chordLabels, pressMatchesChord } from "./palette-chords.ts";

const press = (
  key: string,
  modifiers: Partial<Record<"meta" | "ctrl" | "alt" | "shift", boolean>> = {},
) => ({
  key,
  metaKey: modifiers.meta ?? false,
  ctrlKey: modifiers.ctrl ?? false,
  altKey: modifiers.alt ?? false,
  shiftKey: modifiers.shift ?? false,
});

describe("palette chords", () => {
  it("labels item Command chords the way the footer and DeskPalette write them", () => {
    const bindings = {
      macos: ["Meta+Shift+f"],
      windows: ["Ctrl+Shift+f"],
      linux: ["Ctrl+Shift+f"],
    };
    expect(chordLabels(bindings, "macos")).toEqual(["⇧⌘F"]);
    expect(chordLabels(bindings, "linux")).toEqual(["Ctrl+Shift+F"]);
    const alternate = { macos: ["Meta+Enter"], windows: ["Ctrl+Enter"], linux: ["Ctrl+Enter"] };
    expect(chordLabels(alternate, "macos")).toEqual(["⌘↵"]);
    expect(chordLabels(alternate, "windows")).toEqual(["Ctrl+↵"]);
    expect(chordLabels({ macos: ["Enter"], windows: [], linux: [] }, "macos")).toEqual(["↵"]);
  });

  it("matches a press only with exactly the chord's modifiers", () => {
    expect(pressMatchesChord("Meta+Shift+f", press("F", { meta: true, shift: true }))).toBe(true);
    expect(pressMatchesChord("Meta+Shift+f", press("f", { meta: true }))).toBe(false);
    expect(pressMatchesChord("Meta+Enter", press("Enter", { meta: true }))).toBe(true);
    expect(pressMatchesChord("Meta+Enter", press("Enter", { meta: true, alt: true }))).toBe(false);
    expect(pressMatchesChord("Ctrl+Enter", press("Enter", { meta: true }))).toBe(false);
  });

  it("opens the action panel with Cmd+K on macOS and Ctrl+K elsewhere", () => {
    expect(pressMatchesChord(actionPanelChord("macos"), press("k", { meta: true }))).toBe(true);
    expect(pressMatchesChord(actionPanelChord("windows"), press("k", { ctrl: true }))).toBe(true);
    expect(
      pressMatchesChord(actionPanelChord("macos"), press("k", { meta: true, shift: true })),
    ).toBe(false);
  });
});
