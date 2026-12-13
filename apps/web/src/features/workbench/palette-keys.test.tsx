import type { ItemAction } from "@sigo/commands";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { PaletteActionPanel } from "./palette-action-panel.tsx";
import { guardPaletteKeys, itemKeyIntent } from "./palette-keys.ts";

// The palette dialog's key entry (`guardPaletteKeys` on its capture phase) decides IME composition once for the
// Results list and the action panel alike.

const everywhere = (...chords: string[]) => ({ macos: chords, windows: chords, linux: chords });

const actions: ItemAction[] = [
  {
    id: "open-space",
    title: "Open",
    bindings: everywhere("Enter"),
    availability: { available: true },
  },
  {
    id: "open-space-window",
    title: "Open in new window",
    bindings: { macos: ["Meta+Enter"], windows: ["Ctrl+Enter"], linux: ["Ctrl+Enter"] },
    availability: { available: true },
  },
  {
    id: "rename-space",
    title: "Rename Space",
    bindings: everywhere("Meta+Shift+r"),
    availability: { available: false, reason: "Computer offline" },
  },
];

function renderPanel() {
  const onRun = vi.fn();
  const onClose = vi.fn();
  render(
    <div onKeyDownCapture={guardPaletteKeys}>
      <PaletteActionPanel
        title="sigo-web"
        actions={actions}
        platform="macos"
        onRun={onRun}
        onClose={onClose}
      />
    </div>,
  );
  return { onRun, onClose, field: screen.getByRole("textbox", { name: "Search actions" }) };
}

describe("palette key entry", () => {
  it("runs the action panel's chords: Cmd+K closes it, a bound chord runs its Command", () => {
    const { onRun, onClose, field } = renderPanel();
    fireEvent.keyDown(field, { key: "Enter", metaKey: true });
    expect(onRun).toHaveBeenCalledWith("open-space-window");
    fireEvent.keyDown(field, { key: "k", metaKey: true });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("never runs an unavailable Command from its chord", () => {
    const { onRun, field } = renderPanel();
    fireEvent.keyDown(field, { key: "R", metaKey: true, shiftKey: true });
    expect(onRun).not.toHaveBeenCalled();
  });

  it.each([
    ["isComposing", { isComposing: true }],
    ["keyCode 229", { keyCode: 229 }],
  ])("gives every action panel key to the IME while it composes (%s)", (_, composing) => {
    const { onRun, onClose, field } = renderPanel();
    fireEvent.keyDown(field, { key: "Enter", metaKey: true, ...composing });
    fireEvent.keyDown(field, { key: "k", metaKey: true, ...composing });
    fireEvent.keyDown(field, { key: "Enter", ...composing });
    expect(onRun).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([
    ["isComposing", { isComposing: true }],
    ["keyCode 229", { keyCode: 229 }],
  ])(
    "leaves the action panel selection alone while the IME picks a candidate (%s)",
    (_, composing) => {
      const { onRun, field } = renderPanel();
      // Arrow keys choose IME candidates; the list must not move under them.
      fireEvent.keyDown(field, { key: "ArrowDown", ...composing });
      fireEvent.keyDown(field, { key: "Enter" });
      expect(onRun).toHaveBeenCalledWith("open-space");
    },
  );
});

describe("item key intent", () => {
  const press = (init: KeyboardEventInit) =>
    new KeyboardEvent("keydown", { cancelable: true, ...init });

  it("reads the alternate open chord from the Command's binding on each platform", () => {
    expect(itemKeyIntent(press({ key: "Enter", metaKey: true }), "macos", actions)).toEqual({
      kind: "run",
      id: "open-space-window",
    });
    expect(itemKeyIntent(press({ key: "Enter", ctrlKey: true }), "linux", actions)).toEqual({
      kind: "run",
      id: "open-space-window",
    });
  });

  it("swallows a modified Enter no Command takes, and leaves plain Enter to the list", () => {
    const primaryOnly = actions.slice(0, 1);
    expect(itemKeyIntent(press({ key: "Enter", metaKey: true }), "macos", primaryOnly)).toEqual({
      kind: "swallow",
    });
    expect(itemKeyIntent(press({ key: "Enter" }), "macos", actions)).toBeUndefined();
  });

  it("is the action panel chord for Cmd+K on macOS and Ctrl+K elsewhere", () => {
    expect(itemKeyIntent(press({ key: "k", metaKey: true }), "macos", [])).toEqual({
      kind: "action-panel",
    });
    expect(itemKeyIntent(press({ key: "k", ctrlKey: true }), "windows", [])).toEqual({
      kind: "action-panel",
    });
    expect(itemKeyIntent(press({ key: "k", ctrlKey: true }), "macos", [])).toBeUndefined();
  });

  it("ignores keys an IME composes", () => {
    expect(
      itemKeyIntent(press({ key: "Enter", metaKey: true, isComposing: true }), "macos", actions),
    ).toBeUndefined();
  });
});
