import { act, createElement, type ReactNode } from "react";
import { createRoot } from "test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  StyleSheet: { create: (styles: object) => styles },
}));
vi.mock("../ui/index.ts", () => ({
  FormScrollView: "FormScrollView",
  SettingsGroup: "SettingsGroup",
  SettingsRow: ({ control, ...props }: { control?: ReactNode; [key: string]: unknown }) =>
    createElement("SettingsRow", props, control),
  Toggle: "Toggle",
  TERMINAL_KEY_PAGES: [
    {
      id: "common",
      keys: [
        { id: "escape", glyph: "esc" },
        { id: "control", glyph: "ctrl" },
        { id: "alternate", glyph: "alt" },
        { id: "tab", glyph: "tab" },
        { id: "shift-tab", glyph: "⇧tab" },
        { id: "backspace", glyph: "del" },
      ],
    },
    {
      id: "control",
      keys: [
        { id: "ctrl-c", glyph: "⌃C" },
        { id: "ctrl-d", glyph: "⌃D" },
        { id: "ctrl-z", glyph: "⌃Z" },
        { id: "ctrl-l", glyph: "⌃L" },
        { id: "ctrl-r", glyph: "⌃R" },
        { id: "ctrl-u", glyph: "⌃U" },
      ],
    },
    {
      id: "symbols",
      keys: [
        { id: "pipe", glyph: "|" },
        { id: "tilde", glyph: "~" },
        { id: "slash", glyph: "/" },
        { id: "dash", glyph: "-" },
        { id: "underscore", glyph: "_" },
        { id: "backslash", glyph: "\\" },
      ],
    },
  ],
}));

import { terminalKeyBarPagesStore } from "../storage/preferences-storage.ts";
import { formatKeyBarSummary, KeyBarSettingsScreen } from "./key-bar-settings-screen.tsx";

afterEach(() => {
  terminalKeyBarPagesStore.clear();
});

describe("KeyBarSettingsScreen", () => {
  it("formats active page and key counts", () => {
    expect(formatKeyBarSummary(["common", "control", "symbols"])).toBe("3 pages · 18 keys");
    expect(formatKeyBarSummary(["common"])).toBe("1 page · 6 keys");
  });

  it("toggles pages, prevents disabling the last active page, and resets to default", () => {
    const renderer = createRoot();
    act(() => renderer.render(<KeyBarSettingsScreen />));

    const toggle = (id: string) =>
      renderer.container.queryAll(({ props }) => props.testID === `settings-key-bar-page-${id}`)[0];

    expect(toggle("common")?.props.on).toBe(true);
    expect(
      renderer.container.queryAll(({ props }) => props.testID === "settings-key-bar-reset"),
    ).toHaveLength(0);

    act(() => toggle("control")?.props.onChange(false));
    act(() => toggle("symbols")?.props.onChange(false));
    expect(terminalKeyBarPagesStore.getState()).toEqual(["common"]);
    expect(toggle("common")?.props.disabled).toBe(true);

    // Attempting to turn off the last page is ignored.
    act(() => toggle("common")?.props.onChange(false));
    expect(terminalKeyBarPagesStore.getState()).toEqual(["common"]);

    // Reset restores all 3 pages.
    const reset = renderer.container.queryAll(
      ({ props }) => props.testID === "settings-key-bar-reset",
    )[0];
    expect(reset).toBeDefined();
    act(() => reset?.props.onPress());
    expect(terminalKeyBarPagesStore.getState()).toEqual(["common", "control", "symbols"]);

    act(() => renderer.unmount());
  });
});
